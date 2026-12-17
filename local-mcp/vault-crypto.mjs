// The vault's encryption in pure node:crypto, byte-compatible with src/crypto/VaultCrypto.ts.
// Blob layout: MAGIC('VSE') | VERSION(1) | NONCE(12) | CIPHERTEXT+TAG(16).
// Convergent: nonce = HMAC-SHA256(key, VERSION | pathLen(4 LE) | path | plain)[0:12].
// KDF: PBKDF2-HMAC-SHA256, 600000 iterations, 32-byte key. AAD = path.
import { pbkdf2Sync, createHmac, createCipheriv, createDecipheriv } from 'node:crypto';

export const MAGIC = Buffer.from('VSE', 'latin1');
export const VERSION = 1;
const NONCE_LEN = 12;
const TAG_LEN = 16;
const HEADER_LEN = MAGIC.length + 1;
const PBKDF2_ITER = 600_000;

export function deriveKey(passphrase, salt) {
  return pbkdf2Sync(Buffer.from(passphrase, 'utf8'), Buffer.from(salt), PBKDF2_ITER, 32, 'sha256');
}

function deriveNonce(key, path, plain) {
  const pathBytes = Buffer.from(path, 'utf8');
  const msg = Buffer.alloc(1 + 4 + pathBytes.length + plain.length);
  msg[0] = VERSION;
  msg.writeUInt32LE(pathBytes.length, 1);
  pathBytes.copy(msg, 5);
  Buffer.from(plain).copy(msg, 5 + pathBytes.length);
  return createHmac('sha256', key).update(msg).digest().subarray(0, NONCE_LEN);
}

/** Proof that a key holder deleted the blob with this hash at this encrypted path (see VaultCrypto.ts). */
export function deletionProof(key, encPath, blobHashHex) {
  return createHmac('sha256', key).update(`cipher-sync/delete/v1\0${encPath}\0${blobHashHex}`, 'utf8').digest('hex');
}

/** MAC of a version stamp (see VaultCrypto.ts): the writer's proof of which version of a path a blob is. */
export function versionMac(key, encPath, blobHashHex, version) {
  return createHmac('sha256', key).update(`cipher-sync/version/v1\0${encPath}\0${blobHashHex}\0${version}`, 'utf8').digest('hex');
}

export function encryptBlob(key, path, plain) {
  const nonce = deriveNonce(key, path, plain);
  const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_LEN });
  cipher.setAAD(Buffer.from(path, 'utf8'));
  const ct = Buffer.concat([cipher.update(Buffer.from(plain)), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([MAGIC, Buffer.from([VERSION]), nonce, ct, tag]);
}

export function isBlob(buf) {
  return buf.length >= HEADER_LEN + NONCE_LEN + TAG_LEN
    && buf.subarray(0, 3).equals(MAGIC) && buf[3] === VERSION;
}

export function decryptBlob(key, path, blob) {
  if (!isBlob(blob)) throw new Error('not a VSE blob');
  const nonce = blob.subarray(HEADER_LEN, HEADER_LEN + NONCE_LEN);
  const tag = blob.subarray(blob.length - TAG_LEN);
  const ct = blob.subarray(HEADER_LEN + NONCE_LEN, blob.length - TAG_LEN);
  const decipher = createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_LEN });
  decipher.setAAD(Buffer.from(path, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]);
}

// --- Path (filename/folder) encryption — byte-compatible with plugin VaultCrypto ---
const PATH_AAD = Buffer.from('vault-path', 'utf8');
const B32 = 'abcdefghijklmnopqrstuvwxyz234567';

function base32encode(bytes) {
  let bits = 0, val = 0, out = '';
  for (const b of bytes) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function base32decode(s) {
  let bits = 0, val = 0; const out = [];
  for (const ch of s) {
    const idx = B32.indexOf(ch);
    if (idx < 0) continue;
    val = (val << 5) | idx; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return Buffer.from(out);
}
function componentNonce(key, component) {
  const msg = Buffer.concat([Buffer.from([0xfe]), component]);
  return createHmac('sha256', key).update(msg).digest().subarray(0, NONCE_LEN);
}
export function encryptPathComponent(key, component) {
  const bytes = Buffer.from(component, 'utf8');
  const nonce = componentNonce(key, bytes);
  const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_LEN });
  cipher.setAAD(PATH_AAD);
  const ct = Buffer.concat([cipher.update(bytes), cipher.final(), cipher.getAuthTag()]);
  return base32encode(Buffer.concat([nonce, ct]));
}
export function decryptPathComponent(key, enc) {
  const data = base32decode(enc);
  const nonce = data.subarray(0, NONCE_LEN);
  const tag = data.subarray(data.length - TAG_LEN);
  const ct = data.subarray(NONCE_LEN, data.length - TAG_LEN);
  const decipher = createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_LEN });
  decipher.setAAD(PATH_AAD);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}
const MAX_NAME = 200;
const NAME_CHUNK = 180;
export function encryptPath(key, path) {
  const out = [];
  for (const c of path.split('/')) {
    if (c === '') { out.push(''); continue; }
    const enc = encryptPathComponent(key, c);
    if (enc.length <= MAX_NAME) { out.push(enc); continue; }
    const chunks = [];
    for (let i = 0; i < enc.length; i += NAME_CHUNK) chunks.push(enc.slice(i, i + NAME_CHUNK));
    out.push(`8${chunks.length}-${chunks[0]}`);
    for (let i = 1; i < chunks.length; i++) out.push(chunks[i]);
  }
  return out.join('/');
}
export function decryptPath(key, encPath) {
  const parts = encPath.split('/');
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p === '') { out.push(''); continue; }
    const m = /^8(\d+)-(.*)$/.exec(p);
    if (m) {
      const n = parseInt(m[1], 10);
      let enc = m[2];
      for (let j = 1; j < n; j++) { i++; enc += parts[i] ?? ''; }
      out.push(decryptPathComponent(key, enc));
    } else {
      out.push(decryptPathComponent(key, p));
    }
  }
  return out.join('/');
}
