# Security policy

## Reporting a vulnerability

Report it privately through
[GitHub private vulnerability reporting](https://github.com/Danny-sth/cipher-sync/security/advisories/new).
Do not open a public issue for a security problem.

Include what an attacker needs (access to the server, to the network, to a device), what
they gain, and steps to reproduce it. You will get a reply within a week.

## Supported versions

Fixes go into the latest release of the plugin and the `main` branch of the server.

## Scope

In scope:

- anything that lets the server, or someone on the network, learn the content or the names of
  files in an encrypted vault;
- anything that lets them change a file without the devices noticing;
- bypassing the server's token checks;
- a sync that loses or overwrites data.

Known and documented, so not a vulnerability: the server sees how many files there are, their
sizes, the shape of the folder tree, and whether a file changed. Encryption is convergent by
design. See [docs/encryption-design.md](docs/encryption-design.md).

## Checking the cryptography yourself

[`test/vectors/crypto-v1.json`](test/vectors/crypto-v1.json) holds known-answer vectors for
key derivation, content encryption and name encryption. `npm test` checks them against the
plugin, against the server-side mirror, and against an independent decryption written with
Node's built-in `crypto` module.
