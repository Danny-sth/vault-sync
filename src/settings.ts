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
export function resolveSettings(
  stored: Partial<CipherSyncSettings> | null,
  secrets: Partial<Secrets> = {}
): { settings: CipherSyncSettings; save: boolean } {
  const settings = Object.assign({}, DEFAULT_SETTINGS, stored);
  // A secret still in the stored settings comes from a release that kept them in data.json:
  // it is used once and moves to the keychain on the save this asks for.
  let save = false;
  for (const key of SECRET_KEYS) {
    if (stored?.[key]) save = true;
    else settings[key] = secrets[key] ?? '';
  }
  if (isUuid(settings.deviceId)) return { settings, save };
  return { settings: { ...settings, deviceId: crypto.randomUUID() }, save: true };
}

/**
 * The settings that open the vault or the server. They are kept in Obsidian's keychain
 * (encrypted by the operating system: Keychain, DPAPI, libsecret, the mobile keystore), not in
 * the plugin's data.json, which sits in the vault folder as plain text where backups, other
 * sync tools and any app with file access can read it.
 */
export const SECRET_KEYS = ['token', 'encryptionPassphrase', 'encryptionSaltB64'] as const;
export type SecretKey = (typeof SECRET_KEYS)[number];
export type Secrets = Pick<CipherSyncSettings, SecretKey>;

/** The keychain entry of a secret. One vault has one keychain, shared by its plugins. */
export function secretId(key: SecretKey): string {
  return `cipher-sync-${key.toLowerCase()}`;
}

/** What goes to data.json: everything but the secrets. */
export function withoutSecrets(settings: CipherSyncSettings): CipherSyncSettings {
  return { ...settings, token: '', encryptionPassphrase: '', encryptionSaltB64: '' };
}
