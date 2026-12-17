# Encryption design

Cipher Sync encrypts the vault on the device. The server is zero-knowledge: it stores and
relays ciphertext, and it never holds the key.

## Threat model

| Protected against | How |
|---|---|
| Someone reading the server's disk or its backups | Only ciphertext is stored: content, file names and folder names |
| Someone reading the traffic | Only ciphertext is sent, inside TLS when the server is behind a TLS proxy |
| A server that swaps one file's content for another's | The path is authenticated together with the content |
| A wrong passphrase on one device | The sync stops instead of treating the vault as empty |

Not protected against: a compromised device (it holds the key), and a server that withholds
or rolls back files. The server also learns the shape of the vault: how many files there
are, how large each one is, how the folder tree is nested, and when a file changes.

## Key

`key = PBKDF2-HMAC-SHA256(passphrase, salt, 600 000 iterations)`, 256 bits.

The passphrase and the per-vault salt are entered on every device by the user. Neither is
sent to the server. PBKDF2 runs in native WebCrypto off the UI thread. Argon2id was
considered and rejected: the available synchronous JavaScript implementations freeze the
Obsidian interface for seconds, worst on mobile. PBKDF2 is not memory-hard, so use a long
passphrase.

## Content

Each file becomes one self-describing blob:

```
"VSE" (3 bytes) | version (1 byte) | nonce (12 bytes) | AES-256-GCM ciphertext + tag
```

- The relative path is bound as associated data, so a blob does not decrypt at another path.
- The nonce is derived, not random:
  `nonce = HMAC-SHA256(key, version | pathLength | path | plaintext)[0..12]`.

This makes the encryption *convergent*: the same content at the same path always gives the
same blob. The sync protocol depends on it. The server compares SHA-256 hashes of blobs to
detect unchanged files and to resolve conflicts, and a random nonce would change the hash
on every save. A (key, nonce) pair repeats only for the identical message, which is safe
for GCM. The cost is that the server can tell that a file did or did not change.

## Names

Every path component is encrypted on its own with AES-256-GCM and a nonce derived from the
component, then encoded in lowercase base32. The result is a valid file name on every file
system, the folder tree keeps its shape, and the same name always maps to the same
ciphertext, so a client can decrypt a listing back into real names.

## What the server does

It stores blobs under encrypted paths, hashes them, orders changes with a sequence number
and keeps deletion records. It never decrypts. Searching and reading notes happen on a
device that holds the key, including the MCP bridge in [`local-mcp/`](../local-mcp).

## Changing the key

A new passphrase or salt changes every path and every blob. To the server that looks like
the whole vault being deleted and replaced. Change the key only with the server stopped:
re-encrypt the stored vault, clear the server's metadata, start it, then enter the new
passphrase and salt on every device.

## Implementation

- Plugin: [`src/crypto/`](../src/crypto), built on the audited
  [noble](https://paulmillr.com/noble/) libraries.
- Server-side tools and the MCP bridge: [`server/scripts/vault-crypto.mjs`](../server/scripts/vault-crypto.mjs),
  a mirror of the plugin's module.
