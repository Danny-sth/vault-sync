import { CipherSyncSettings, DEFAULT_SETTINGS } from './types';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

/**
 * Stored settings over the defaults. The device ID is a UUID: a new device has none and
 * an old one may carry a legacy value. Both get `crypto.randomUUID()`, and `save` asks the
 * caller to persist it at once so the ID stays stable across restarts (the client uses it
 * to drop the echo of its own changes).
 */
export function resolveSettings(stored: Partial<CipherSyncSettings> | null): { settings: CipherSyncSettings; save: boolean } {
  const settings = Object.assign({}, DEFAULT_SETTINGS, stored);
  if (isUuid(settings.deviceId)) return { settings, save: false };
  return { settings: { ...settings, deviceId: crypto.randomUUID() }, save: true };
}
