export interface FileChangedMessage {
  type: 'file_changed';
  path: string;
  hash: string;
  mtime: number;
  size: number;
  seq: number;
  deviceId: string;
  version?: number;
  versionMac?: string;
}

export interface FileDeletedMessage {
  type: 'file_deleted';
  path: string;
  seq: number;
  deviceId: string;
  proof?: string;
  hash?: string;
}

export interface SyncResponse {
  type: 'sync_response';
  requestId?: string;
  currentSeq: number;
  /**
   * Identity of the server's database: born with it, the same in every response until the
   * database is lost or replaced. Absent from servers older than 2.1.0.
   */
  serverEpoch?: string;
  files: FileInfo[];
  tombstones: TombstoneInfo[];
  /**
   * True when the response is the complete server state (reconcile by absence). False/absent
   * when it is a sparse delta (apply additively, never delete by absence). The server decides,
   * promoting a stale device to a full reconcile when its lastSeq predates pruned tombstones.
   */
  fullState?: boolean;
}

export interface FileInfo {
  path: string;
  hash: string;
  mtime: number;
  size: number;
  seq: number;
  /** The writer's version stamp, when the content has one; see VaultCrypto.versionMac. */
  version?: number;
  versionMac?: string;
}

/** A version of a path and the key holder's MAC over (path, blob hash, version). */
export interface VersionStamp {
  version: number;
  mac: string;
}

export interface TombstoneInfo {
  path: string;
  deletedAt: number;
  seq: number;
  /** Set when a key holder signed the deletion: the proof and the hash of the deleted blob. */
  proof?: string;
  hash?: string;
}

/** What a deleting key holder sends with a deletion; see VaultCrypto.deletionProof. */
export interface SignedDeletion {
  proof: string;
  hash: string;
}

export interface SyncRequest {
  requestId: string;
  lastSeq: number;
  deviceId: string;
}

export type ServerMessage = FileChangedMessage | FileDeletedMessage | SyncResponse;

export interface PendingOperation {
  id: string;
  type: 'upload' | 'delete';
  path: string;
  timestamp: number;
  retries: number;
}

export interface CipherSyncSettings {
  serverUrl: string;
  token: string;
  deviceId: string;
  deviceName: string;
  autoConnect: boolean;
  syncOnStart: boolean;
  /** Sync program code in the configuration folder (plugins' main.js). See SyncFilter.setSyncCode. */
  syncPluginCode: boolean;
  debounceMs: number;
  reconnectDelayMs: number;
  heartbeatIntervalMs: number;
  syncTimeoutMs: number;
  retryAttempts: number;
  // End-to-end encryption. When enabled, file content is encrypted client-side
  // (convergent AES-256-GCM, see VaultCipher) before upload and decrypted after
  // download — the server stores and hashes only ciphertext blobs. The passphrase
  // and salt never leave the device. Both passphrase and salt must match across
  // all devices, or they cannot read each other's files.
  // The token, the passphrase and the salt live in the keychain, not in data.json (see settings.ts).
  encryptionEnabled: boolean;
  encryptionPassphrase: string;
  /** Per-vault salt, base64. Generated once; must be identical on every device. */
  encryptionSaltB64: string;
}

export const DEFAULT_SETTINGS: CipherSyncSettings = {
  serverUrl: '',
  token: '',
  deviceId: '',
  deviceName: '',
  autoConnect: true,
  syncOnStart: true,
  syncPluginCode: false,
  debounceMs: 500,
  reconnectDelayMs: 5000,
  heartbeatIntervalMs: 10000,
  syncTimeoutMs: 120000,
  retryAttempts: 3,
  encryptionEnabled: true,
  encryptionPassphrase: '',
  encryptionSaltB64: '',
};

export type ConnectionState = 'disconnected' | 'connecting' | 'connected' | 'error';
