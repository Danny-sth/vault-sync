import { describe, it, expect } from 'vitest';
import { createDecipheriv, createHmac, pbkdf2Sync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as plugin from '../src/crypto/VaultCrypto';
import * as mirrorModule from '../server/scripts/vault-crypto.mjs';

/**
 * Known-answer vectors for the encryption format (test/vectors/crypto-v1.json).
 *
 * Three implementations must agree on every vector: the plugin (noble), the server-side
 * mirror used by the MCP bridge (Node crypto), and the independent checks below, which
 * are written from the format description and share no code with either.
 * A change that breaks a vector changes ciphertext on every device: it needs a new blob
 * version and new vectors, never an edit of these.
 */
interface Vectors {
  kdf: { iterations: number; keyBytes: number };
  keys: { passphrase: string; saltHex: string; keyHex: string }[];
  blobs: { key: number; path: string; plaintextHex: string; blobHex: string }[];
  paths: { key: number; path: string; encrypted: string }[];
}

interface Mirror {
  deriveKey(passphrase: string, salt: Uint8Array): Uint8Array | Promise<Uint8Array>;
  encryptBlob(key: Uint8Array, path: string, plain: Uint8Array): Uint8Array;
  decryptBlob(key: Uint8Array, path: string, blob: Uint8Array): Uint8Array;
  encryptPath(key: Uint8Array, path: string): string;
  decryptPath(key: Uint8Array, encrypted: string): string;
}

const vectors = JSON.parse(readFileSync(join(__dirname, 'vectors/crypto-v1.json'), 'utf8')) as Vectors;
const mirror = mirrorModule as Mirror;

const fromHex = (hex: string): Uint8Array => new Uint8Array(Buffer.from(hex, 'hex'));
const toHex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');
const keyOf = (index: number): Uint8Array => fromHex(vectors.keys[index].keyHex);

describe('encryption vectors: key derivation', () => {
  it.each(vectors.keys)('plugin, mirror and PBKDF2 from node:crypto derive the same key ($saltHex)', async (v) => {
    const salt = fromHex(v.saltHex);
    expect(toHex(await plugin.deriveKey(v.passphrase, salt))).toBe(v.keyHex);
    expect(toHex(await mirror.deriveKey(v.passphrase, Buffer.from(salt)))).toBe(v.keyHex);
    const independent = pbkdf2Sync(v.passphrase, salt, vectors.kdf.iterations, vectors.kdf.keyBytes, 'sha256');
    expect(independent.toString('hex')).toBe(v.keyHex);
  });
});

describe('encryption vectors: content', () => {
  it.each(vectors.blobs)('plugin and mirror produce the same blob for $path', (v) => {
    const key = keyOf(v.key);
    const plain = fromHex(v.plaintextHex);
    expect(toHex(plugin.encryptBlob(key, v.path, plain))).toBe(v.blobHex);
    expect(toHex(mirror.encryptBlob(Buffer.from(key), v.path, Buffer.from(plain)))).toBe(v.blobHex);
    expect(toHex(plugin.decryptBlob(key, v.path, fromHex(v.blobHex)))).toBe(v.plaintextHex);
    expect(toHex(mirror.decryptBlob(Buffer.from(key), v.path, Buffer.from(v.blobHex, 'hex')))).toBe(v.plaintextHex);
  });

  it.each(vectors.blobs)('the blob for $path opens with plain AES-256-GCM from node:crypto', (v) => {
    const key = keyOf(v.key);
    const blob = Buffer.from(v.blobHex, 'hex');
    // "VSE" | version | nonce(12) | ciphertext | tag(16)
    expect(blob.subarray(0, 3).toString('latin1')).toBe('VSE');
    expect(blob[3]).toBe(1);
    const nonce = blob.subarray(4, 16);
    const tag = blob.subarray(blob.length - 16);
    const ciphertext = blob.subarray(16, blob.length - 16);
    const decipher = createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAAD(Buffer.from(v.path, 'utf8'));
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    expect(plain.toString('hex')).toBe(v.plaintextHex);
  });

  it.each(vectors.blobs)('the nonce for $path is HMAC-SHA256(key, version | pathLength | path | plaintext)', (v) => {
    const pathBytes = Buffer.from(v.path, 'utf8');
    const header = Buffer.alloc(5);
    header[0] = 1;
    header.writeUInt32LE(pathBytes.length, 1);
    const message = Buffer.concat([header, pathBytes, Buffer.from(v.plaintextHex, 'hex')]);
    const expected = createHmac('sha256', keyOf(v.key)).update(message).digest().subarray(0, 12);
    expect(v.blobHex.slice(8, 32)).toBe(expected.toString('hex'));
  });

  it('a blob does not open at another path', () => {
    const v = vectors.blobs[1];
    expect(() => plugin.decryptBlob(keyOf(v.key), 'Other.md', fromHex(v.blobHex))).toThrow();
  });

  it('a blob does not open with another key', () => {
    const v = vectors.blobs[1];
    expect(() => plugin.decryptBlob(keyOf(1), v.path, fromHex(v.blobHex))).toThrow();
  });
});

describe('encryption vectors: names', () => {
  it.each(vectors.paths)('plugin and mirror encrypt $path to the same name', (v) => {
    const key = keyOf(v.key);
    expect(plugin.encryptPath(key, v.path)).toBe(v.encrypted);
    expect(mirror.encryptPath(Buffer.from(key), v.path)).toBe(v.encrypted);
    expect(plugin.decryptPath(key, v.encrypted)).toBe(v.path);
    expect(mirror.decryptPath(Buffer.from(key), v.encrypted)).toBe(v.path);
  });

  it.each(vectors.paths)('the encrypted form of $path is safe as a file name', (v) => {
    for (const component of v.encrypted.split('/')) {
      expect(component).toMatch(/^[a-z2-7-]+$|^8\d+-[a-z2-7]+$/);
      expect(component.length).toBeLessThanOrEqual(255);
    }
  });
});

describe('deletion proof', () => {
  it('the plugin, the mirror and an independent HMAC agree', () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i);
    const encPath = 'mfrggzdfmztwq2lk/nbswy3dpeb3w64tmmq';
    const hash = 'a'.repeat(64);
    const expected = createHmac('sha256', key).update(`cipher-sync/delete/v1\0${encPath}\0${hash}`).digest('hex');
    expect(plugin.deletionProof(key, encPath, hash)).toBe(expected);
    expect((mirrorModule as unknown as { deletionProof(k: Uint8Array, p: string, h: string): string }).deletionProof(key, encPath, hash)).toBe(expected);
  });
});

describe('version stamp', () => {
  it('the plugin, the mirror and an independent HMAC agree', () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i);
    const encPath = 'mfrggzdfmztwq2lk/nbswy3dpeb3w64tmmq';
    const hash = 'b'.repeat(64);
    const version = 1797465600000;
    const expected = createHmac('sha256', key).update(`cipher-sync/version/v1\0${encPath}\0${hash}\0${version}`).digest('hex');
    expect(plugin.versionMac(key, encPath, hash, version)).toBe(expected);
    expect((mirrorModule as unknown as { versionMac(k: Uint8Array, p: string, h: string, v: number): string }).versionMac(key, encPath, hash, version)).toBe(expected);
  });
});
