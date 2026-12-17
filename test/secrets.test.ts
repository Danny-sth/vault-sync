import { describe, it, expect } from 'vitest';
import { resolveSettings, secretId, withoutSecrets, SECRET_KEYS } from '../src/settings';
import { DEFAULT_SETTINGS } from '../src/types';

const DEVICE = '11111111-2222-4333-8444-555555555555';

describe('секреты живут в связке ключей, а не в data.json (17.12.2026)', () => {
  it('в data.json секреты не попадают', () => {
    const settings = { ...DEFAULT_SETTINGS, deviceId: DEVICE, token: 't', encryptionPassphrase: 'p', encryptionSaltB64: 's' };
    const stored = withoutSecrets(settings);
    for (const key of SECRET_KEYS) expect(stored[key]).toBe('');
    expect(stored.deviceId).toBe(DEVICE);
    expect(JSON.stringify(stored)).not.toMatch(/"(t|p|s)"/);
  });

  it('секреты читаются из связки ключей', () => {
    const r = resolveSettings({ deviceId: DEVICE }, { token: 't', encryptionPassphrase: 'p', encryptionSaltB64: 's' });
    expect(r.settings).toMatchObject({ token: 't', encryptionPassphrase: 'p', encryptionSaltB64: 's' });
    expect(r.save).toBe(false);
  });

  it('секреты из data.json старого релиза используются и уезжают в связку ключей (save)', () => {
    const r = resolveSettings({ deviceId: DEVICE, token: 'old-t', encryptionPassphrase: 'old-p', encryptionSaltB64: 'old-s' }, {});
    expect(r.settings).toMatchObject({ token: 'old-t', encryptionPassphrase: 'old-p', encryptionSaltB64: 'old-s' });
    expect(r.save).toBe(true);
  });

  it('пустые строки в data.json не затирают связку ключей', () => {
    const r = resolveSettings({ deviceId: DEVICE, token: '', encryptionPassphrase: '' }, { token: 't', encryptionPassphrase: 'p' });
    expect(r.settings.token).toBe('t');
    expect(r.settings.encryptionPassphrase).toBe('p');
  });

  it('id записи — строчные буквы, цифры и дефисы, как требует связка ключей', () => {
    for (const key of SECRET_KEYS) expect(secretId(key)).toMatch(/^[a-z0-9-]+$/);
  });

  it('шифрование включено по умолчанию', () => {
    expect(resolveSettings(null).settings.encryptionEnabled).toBe(true);
  });
});
