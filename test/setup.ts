// SyncStatusNotice uses window.setTimeout; node has no window — alias it to globalThis.
(globalThis as any).window = globalThis;

// Pure-logic tests (TombstoneLogic, SyncFilter) run without a SyncManager, which is
// what normally hands the vault's configuration folder to SyncFilter.
import { SyncFilter } from '../src/sync/SyncFilter';
SyncFilter.setConfigDir('.obsidian');
