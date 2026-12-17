import { FileInfo, ServerMessage, SignedDeletion, SyncResponse, TombstoneInfo, VersionStamp } from '../../src/types';

export interface ServerFile {
  content: Uint8Array;
  hash: string;
  mtime: number;
  seq: number;
  stamp?: VersionStamp;
}

export type UploadResult =
  | { status: 200; seq: number }
  | { status: 409; error: 'conflict' | 'deleted'; currentHash?: string; deletedSeq?: number };

/**
 * Behavioural mirror of the real server (FileController + SyncService), kept
 * deliberately small: seq counter, live files, tombstones, tombstone floor,
 * resurrection check on upload (baseSeq vs tombstone seq), optimistic
 * concurrency (baseHash), sparse delta vs full-state promotion below the floor,
 * and broadcasts to every connected device except the origin.
 */
export class InMemoryServer {
  private seq = 0;
  readonly files = new Map<string, ServerFile>();
  readonly tombstones = new Map<string, { seq: number; deletedAt: number; proof?: string; hash?: string }>();
  tombstoneFloor = 0;

  /**
   * @param epoch - what the real server keeps in sync_meta and sends with every sync response:
   *   a value born with its database. `undefined` plays a server from before epochs existed.
   */
  constructor(readonly epoch: string | undefined = `epoch-${Math.random()}`) {}

  private subscribers = new Map<string, (msg: ServerMessage) => void>();

  subscribe(deviceId: string, handler: (msg: ServerMessage) => void): void {
    this.subscribers.set(deviceId, handler);
  }

  unsubscribe(deviceId: string): void {
    this.subscribers.delete(deviceId);
  }

  private broadcast(origin: string, msg: ServerMessage): void {
    for (const [deviceId, handler] of this.subscribers) {
      if (deviceId === origin) continue; // the real client filters its own deviceId
      handler(msg);
    }
  }

  /** Mirrors FileController.uploadFinalize. */
  upload(path: string, content: Uint8Array, hash: string, mtime: number, baseHash: string, baseSeq: number, deviceId: string, stamp?: VersionStamp): UploadResult {
    const tomb = this.tombstones.get(path);
    if (tomb) {
      if (baseSeq !== 0 && baseSeq < tomb.seq) {
        return { status: 409, error: 'deleted', deletedSeq: tomb.seq };
      }
    }
    const existing = this.files.get(path);
    // Пустая база = «я не видел этот путь»: это создание, а не правка. Если путь уже есть
    // на сервере с другим содержимым, молча перезаписывать нельзя (устройство могло
    // создать файл офлайн, пока сервер ушёл вперёд) — клиент сверится и сохранит свою копию.
    if (existing) {
      if (existing.hash !== hash && existing.hash !== baseHash) {
        return { status: 409, error: 'conflict', currentHash: existing.hash };
      }
    }
    const seq = ++this.seq;
    this.files.set(path, { content: content.slice(0), hash, mtime, seq, stamp });
    if (tomb) this.tombstones.delete(path); // "tombstone cleared after store"
    this.broadcast(deviceId, {
      type: 'file_changed', path, hash, mtime, size: content.byteLength, seq, deviceId,
      version: stamp?.version, versionMac: stamp?.mac,
    });
    return { status: 200, seq };
  }

  /** Mirrors SyncService.processFileDelete: a repeated deletion keeps the first tombstone. */
  delete(path: string, deviceId: string, signed?: SignedDeletion): { seq: number } {
    const standing = this.tombstones.get(path);
    if (!this.files.has(path) && standing) return { seq: standing.seq }; // already gone: the first tombstone stands
    const seq = ++this.seq;
    this.files.delete(path);
    this.tombstones.set(path, { seq, deletedAt: Date.now(), ...signed });
    this.broadcast(deviceId, { type: 'file_deleted', path, seq, deviceId, ...signed });
    return { seq };
  }

  /** Mirrors FileController.stamp: a stamp for content already stored, applied only while the hash stands. */
  stamp(path: string, hash: string, stamp: VersionStamp): boolean {
    const f = this.files.get(path);
    if (!f || f.hash !== hash || (f.stamp && stamp.version <= f.stamp.version)) return false;
    f.stamp = stamp;
    return true;
  }

  /** The server itself puts content at a path, past every device: what a hostile or restored server does. */
  plant(path: string, file: Omit<ServerFile, 'seq'>): void {
    const seq = ++this.seq;
    this.files.set(path, { ...file, seq });
    this.tombstones.delete(path);
    this.broadcast('server', {
      type: 'file_changed', path, hash: file.hash, mtime: file.mtime, size: file.content.byteLength, seq, deviceId: 'server',
      version: file.stamp?.version, versionMac: file.stamp?.mac,
    });
  }

  download(path: string): { content: Uint8Array; hash: string; stamp?: VersionStamp } | null {
    const f = this.files.get(path);
    return f ? { content: f.content.slice(0), hash: f.hash, stamp: f.stamp } : null;
  }

  /** Mirrors SyncService.getChangesSince: sparse delta, or full state below the floor. */
  sync(lastSeq: number): SyncResponse {
    if (lastSeq <= 0 || lastSeq < this.tombstoneFloor) return this.fullState();
    const files: FileInfo[] = [];
    for (const [path, f] of this.files) {
      if (f.seq > lastSeq) files.push({ path, hash: f.hash, mtime: f.mtime, size: f.content.byteLength, seq: f.seq, version: f.stamp?.version, versionMac: f.stamp?.mac });
    }
    const tombstones: TombstoneInfo[] = [];
    for (const [path, t] of this.tombstones) {
      if (t.seq > lastSeq) tombstones.push({ path, deletedAt: t.deletedAt, seq: t.seq, proof: t.proof, hash: t.hash });
    }
    return { type: 'sync_response', currentSeq: this.seq, serverEpoch: this.epoch, files, tombstones, fullState: false };
  }

  fullState(): SyncResponse {
    const files: FileInfo[] = [];
    for (const [path, f] of this.files) {
      files.push({ path, hash: f.hash, mtime: f.mtime, size: f.content.byteLength, seq: f.seq, version: f.stamp?.version, versionMac: f.stamp?.mac });
    }
    const tombstones: TombstoneInfo[] = [];
    for (const [path, t] of this.tombstones) {
      tombstones.push({ path, deletedAt: t.deletedAt, seq: t.seq, proof: t.proof, hash: t.hash });
    }
    return { type: 'sync_response', currentSeq: this.seq, serverEpoch: this.epoch, files, tombstones, fullState: true };
  }

  /** Mirrors the TTL cleanup: prune tombstones and raise the floor to the max pruned seq. */
  pruneAllTombstones(): void {
    for (const [path, t] of this.tombstones) {
      this.tombstoneFloor = Math.max(this.tombstoneFloor, t.seq);
      this.tombstones.delete(path);
    }
  }

  currentSeq(): number {
    return this.seq;
  }

  livePaths(): string[] {
    return [...this.files.keys()].sort();
  }
}
