/**
 * Stops a server from emptying the vault on this device.
 *
 * Deletions are the one destructive thing a sync server can ask of a device: content it cannot
 * forge (every blob is authenticated with the vault key), but "this file was deleted" needs no
 * key. A server that is compromised, restored from a wrong backup or simply broken can send
 * that for every file. So a deletion batch that is large both in count and as a share of what
 * this device has synced is not applied until the user says so.
 */

/** Deletions up to this many are everyday work (a folder cleaned up on another device). */
export const MASS_DELETION_MIN = 20;
/** Above the minimum, a batch is "mass" when it takes more than 1/this of the synced files. */
const MASS_DELETION_SHARE = 4;
/** Live deletions, which arrive one by one, are counted over this long. */
const WINDOW_MS = 60_000;

export function isMassDeletion(planned: number, synced: number): boolean {
  return planned > MASS_DELETION_MIN && planned * MASS_DELETION_SHARE > synced;
}

/** Raised by a sync pass that would delete too much; the pass changes nothing. */
export class MassDeletionError extends Error {
  constructor(readonly planned: number, readonly synced: number) {
    super(`mass deletion refused: ${planned} of ${synced} synced files`);
  }
}

/** Counts live deletions in a sliding window, measured against the vault at the window start. */
export class LiveDeletionWindow {
  private startedAt = 0;
  private count = 0;
  private syncedAtStart = 0;

  /** Whether one more live deletion may be applied. `synced` is read only when a window opens. */
  async admit(now: number, synced: () => Promise<number>): Promise<boolean> {
    if (now - this.startedAt > WINDOW_MS) {
      this.startedAt = now;
      this.count = 0;
      this.syncedAtStart = await synced();
    }
    if (isMassDeletion(this.count + 1, this.syncedAtStart)) return false;
    this.count++;
    return true;
  }
}
