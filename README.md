# Cipher Sync

[![CI](https://github.com/Danny-sth/cipher-sync/actions/workflows/ci.yml/badge.svg)](https://github.com/Danny-sth/cipher-sync/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Danny-sth/cipher-sync)](https://github.com/Danny-sth/cipher-sync/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Real-time sync for [Obsidian](https://obsidian.md) through a server you run yourself, with
end-to-end encryption of both file content **and file names**, and access to the vault for
your AI agents.

Edit a note on your laptop and it is on your phone a moment later. The server in the middle
only ever stores ciphertext: it cannot read your notes, and it cannot even see what they are
called.

The same server is where your agents reach the vault. OpenClaw, Claude Code, Codex, Antigravity, [Duq](https://github.com/duq-ecosystem/duq), Hermes
or any other agent that speaks [MCP](https://modelcontextprotocol.io) can read, search and edit
your notes from anywhere, at any hour, with Obsidian closed on every device. Decryption happens
next to the agent, so the server still sees nothing. [How to connect an agent](#give-ai-agents-access-to-the-vault).

![A line typed on the laptop appears on the phone, and a checkbox ticked on the phone appears on the laptop](docs/screenshots/demo.gif)

![The same vault on a device and on the server](docs/screenshots/server-view.png)

## Features

- **Real-time, both ways.** Changes travel over a WebSocket as you make them, on desktop and mobile.
- **End-to-end encrypted.** AES-256-GCM on the device, before upload. Content, file names and folder names.
- **Zero-knowledge server.** The key is derived on your devices and never sent anywhere.
- **Open to your AI agents.** An MCP server gives OpenClaw, Claude Code, Codex, Antigravity, [Duq](https://github.com/duq-ecosystem/duq), Hermes and other agents the notes: read, search, write, edit. It works against the sync server, so Obsidian does not have to be running, and the server still sees only ciphertext.
- **Works offline.** Edits and deletions made offline are queued and pushed when the connection returns.
- **No silent overwrites.** When two devices change the same file, the losing version is kept as a `(conflict …)` copy.
- **Safe deletions.** A file is removed only when the server recorded its deletion. A file that is merely missing is never treated as deleted.
- **Syncs settings too.** Themes, snippets, hotkeys and other plugins follow you between devices. Workspace layout stays per device.
- **Self-hosted.** One small Java service and a folder on your own machine. No third-party cloud, no subscription.

| A synced vault | The plugin's settings |
|---|---|
| ![A synced vault](docs/screenshots/vault.png) | ![Settings](docs/screenshots/settings.png) |

On mobile:

<p>
  <img src="docs/screenshots/mobile-note.png" width="240" alt="A synced note on mobile">
  <img src="docs/screenshots/mobile-files.png" width="240" alt="The synced vault on mobile">
  <img src="docs/screenshots/mobile-settings.png" width="240" alt="Plugin settings on mobile">
</p>

## What you need to know before installing

Obsidian asks plugin authors to be explicit about the following.

- **Network use.** The plugin talks to exactly one server: the address you enter in its
  settings. It uploads and downloads your vault files there over HTTPS and keeps a WebSocket
  open for change notifications. It contacts nothing else, and it has no telemetry.
- **A server is required.** The plugin does nothing until you run the sync server from this
  repository and point the plugin at it. There is no hosted service and no account: access is
  a token that you generate yourself.
- **What leaves your device.** With encryption on, only ciphertext. With encryption off, your
  files are sent to your server as they are, so turn it on unless you fully trust the machine.
- **Price.** Free and open source under the MIT license.

## Getting started

### 1. Run the server

You need a machine that your devices can reach, with Docker installed.

```bash
git clone https://github.com/Danny-sth/cipher-sync.git
cd cipher-sync
cp .env.example .env
```

Put two random tokens into `.env` (`openssl rand -hex 32` generates one), then start the server:

```bash
docker compose up -d
```

The server listens on `127.0.0.1:8443` in plain HTTP. Put it behind a reverse proxy that
terminates TLS (Caddy, nginx, Traefik) and forwards WebSocket connections, so that your
token never crosses the network unencrypted.

### 2. Install the plugin

In Obsidian open **Settings → Community plugins → Browse**, search for **Cipher Sync**,
install it and enable it.

### 3. Turn on encryption

Do this before the first connection, so that nothing ever reaches the server unencrypted.
On the first device open the plugin settings and:

1. Enable **Encrypt the vault**.
2. Enter a strong **Passphrase**: it is the only thing between a stolen server and your notes.
3. Press **Generate** next to **Salt**.

On every other device enter the **same passphrase and the same salt**. Keep both somewhere
safe: without them the data on the server cannot be decrypted by anyone, including you.
Changing the passphrase or salt later means re-encrypting the whole vault on a stopped server.

### 4. Connect

Fill in:

| Setting | Value |
|---|---|
| Server URL | `wss://your-domain/ws` |
| Server token | `VAULT_SYNC_TOKEN` from the server's `.env` |

Run the **Connect** command. The status bar shows 🟢 when the device is connected.

### Safety nets

- **Secrets are not in the vault folder.** The passphrase, the salt and the server token are
  kept in Obsidian's keychain, encrypted by the operating system (Keychain, DPAPI, libsecret,
  the mobile keystore). The plugin's `data.json` holds none of them, so a backup or another
  sync tool that copies the vault folder does not carry the key away.
- **Encryption is on from the start.** A new install does not connect until the passphrase and
  the salt are set, and turning encryption off asks for confirmation.
- **A server cannot empty your vault.** A deletion made on one of your devices, or through
  the MCP bridge, is signed with the vault key, and the other devices apply it as your own.
  A deletion without a signature can only come from the server itself. When such deletions
  reach more than 20 files that are also more than a quarter of what a device has synced,
  nothing is deleted and you are told; **Full sync and apply deletions** confirms them.
- **Plugin code is not synced.** Obsidian runs a plugin's `main.js` with your rights, so synced
  code would let one compromised device run its code on all the others. Each device installs
  plugins from the directory; their settings still sync. A plugin's release (`main.js`,
  `manifest.json`, `styles.css`) stays on the device as one piece, so a device never sees a
  plugin installed elsewhere as installed here. **Sync plugin code** turns it back on.
- **A server cannot roll a file back.** Every version a device or the MCP bridge writes carries
  a version number signed with the vault key. A device refuses content that is older than what
  it has already seen, or that has no signature where there was one, keeps your copy and tells
  you. **Full sync and accept refused versions** takes such content when the change is yours.
  Update the plugin on all devices together: a device still on 3.4 writes without signatures.
  The MCP bridge holds an agent to the same rule: it does not hand over rolled back content.
- **A lost or replaced server database deletes nothing.** The server database carries an
  identity. A device that meets another one forgets what it knew about the old server and
  uploads its files again, instead of reading "the server has no such file" as "deleted".

## How the encryption works

| | |
|---|---|
| Key | PBKDF2-HMAC-SHA256, 600 000 iterations, from your passphrase and a per-vault salt |
| Content | AES-256-GCM. The file path is bound to the ciphertext as associated data |
| Names | Every path component is encrypted separately and encoded to a file-system-safe name |
| Where | On the device, with [noble](https://paulmillr.com/noble/) cryptography. The server has no key |

One trade-off is deliberate. Encryption is *convergent*: the same content at the same path
always produces the same ciphertext. The protocol relies on this to detect unchanged files
and resolve conflicts without the server reading anything. The cost is that the server can
tell *whether* a file changed and how large it is. It cannot tell what the file contains or
what it is called. The full design is in [docs/encryption-design.md](docs/encryption-design.md).

A wrong passphrase cannot damage your vault: if most of the server's data fails to decrypt,
the plugin stops the sync instead of treating the vault as empty.

### Threat model

| Who | What they can do | What they cannot do |
|---|---|---|
| Someone with the server's disk or backups | Count files, see sizes, the shape of the folder tree and when files change | Read content, file names or folder names |
| Someone on the network | Same as above, if there is no TLS in front of the server | Read or forge files: every blob is authenticated |
| A malicious server | Withhold files, serve an old version, delete what it stores | Read anything, or swap one file's content for another's: the path is authenticated with the content |
| Someone with one of your devices | Everything. The device holds the key | — |

The cryptography has not had an independent audit. What you can check yourself:

- The primitives come from the audited [noble](https://paulmillr.com/noble/) libraries and WebCrypto. Nothing is hand-rolled.
- [`test/vectors/crypto-v1.json`](test/vectors/crypto-v1.json) holds known-answer vectors. `npm test` checks them against the plugin, the server-side mirror, and an independent decryption written with Node's built-in `crypto`.
- Releases are built by GitHub Actions with a [build attestation](https://github.com/Danny-sth/cipher-sync/attestations), and the Obsidian directory reproduces `main.js` from source byte for byte.

Found a problem? See [SECURITY.md](SECURITY.md).

## What is synced

Everything in the vault, including the configuration folder, except:

- the workspace layout (`workspace.json`, `workspace-mobile.json`) and local caches;
- this plugin's own folder. The plugin never updates itself, and its settings hold your token and passphrase;
- the trash (`.trash`), `.git`, `node_modules` and temporary files.

## Give AI agents access to the vault

Most ways to connect an agent to Obsidian need Obsidian running on the same computer, or a
folder of plaintext notes on the machine where the agent lives. Here the vault is already on
your server, encrypted, and reachable at any time, so an agent connects to the server.

```
agent  ──MCP, stdio──▶  cipher-sync-mcp  ──MCP, HTTPS: ciphertext only──▶  your server
(OpenClaw, Claude       holds the vault key,                               stores blobs,
 Code, Duq, Hermes…)    encrypts and decrypts                              never decrypts
```

`cipher-sync-mcp` is a small MCP server that the agent starts next to itself. It holds the
vault key, shows the agent real paths and plaintext, and talks to the sync server only in
encrypted names and blobs. What the agent writes arrives on your devices like an edit from
another device of yours; what you write on a device the agent can read a moment later.

### Connect an agent

You need [Node.js](https://nodejs.org) 20 or newer where the agent runs, and four values:

| Setting | Value |
|---|---|
| `VAULT_MCP_URL` | `https://your-domain/mcp`, the server's MCP endpoint |
| `VAULT_MCP_TOKEN` | `VAULT_SYNC_MCP_TOKEN` from the server's `.env` |
| `VAULT_PASSPHRASE` | The passphrase from the plugin's settings |
| `VAULT_SALT_B64` | The salt from the plugin's settings |

Install the bridge from its release:

```bash
curl -fsSLO https://github.com/Danny-sth/cipher-sync/releases/download/mcp/cipher-sync-mcp.tgz
npm install -g ./cipher-sync-mcp.tgz
```

Check the four values before touching the agent:

```bash
VAULT_MCP_URL=https://your-domain/mcp VAULT_MCP_TOKEN=... VAULT_PASSPHRASE=... VAULT_SALT_B64=... \
  cipher-sync-mcp --check
```

It answers `Connected to your-domain. The key opens 1153 of 1153 file names.`, or says what is
wrong: the address, the token or the key.

Then register the server with the agent. In Claude Code:

```bash
claude mcp add vault \
  -e VAULT_MCP_URL=https://your-domain/mcp -e VAULT_MCP_TOKEN=... \
  -e VAULT_PASSPHRASE=... -e VAULT_SALT_B64=... \
  -- cipher-sync-mcp
```

In any other agent that takes MCP servers as a command with environment variables (OpenClaw,
Codex, Antigravity, [Duq](https://github.com/duq-ecosystem/duq), Hermes and others), give it the same command in the agent's own
configuration format:

```json
{
  "mcpServers": {
    "vault": {
      "command": "cipher-sync-mcp",
      "env": {
        "VAULT_MCP_URL": "https://your-domain/mcp",
        "VAULT_MCP_TOKEN": "...",
        "VAULT_PASSPHRASE": "...",
        "VAULT_SALT_B64": "..."
      }
    }
  }
}
```

To keep the secrets out of the agent's configuration, put them in files instead, readable by
you alone (`chmod 600`; the bridge refuses a file that other users can read):

| File in `~/.config/vault-sync/` | Content |
|---|---|
| `mcp-url` | The address of the MCP endpoint |
| `mcp-token` | The MCP token |
| `key.txt` | Two lines: `VAULT_PASSPHRASE=...` and `VAULT_SALT_B64=...` |

### What the agent can do

| Tool | What it does |
|---|---|
| `vault_list` | Lists note paths, by folder prefix, or only those changed since a moment |
| `vault_search` | Searches notes by words, ignoring case, accents and Latin or Cyrillic spelling |
| `vault_read` | Reads a note |
| `vault_write` | Creates or overwrites a note |
| `vault_edit` | Replaces an exact fragment and leaves the rest of the note untouched |
| `vault_append` | Adds text to the end of a note |
| `vault_delete` | Deletes a note |
| `vault_read_file`, `vault_write_file` | Read and write attachments (images, PDF) as base64 |

### What it cannot do, and what to keep in mind

- **The server learns nothing new.** It sees the same encrypted names and blobs as from a
  device. Search runs next to the agent, over notes it downloads and decrypts there.
- **An agent's writes are signed like a device's.** Every write carries a version number
  signed with the vault key and every deletion a proof, so your devices accept them as your
  own and the deletion valve does not hold them back.
- **A server cannot feed an agent old or forged notes.** The bridge remembers the highest
  version of each note it has seen (in `~/.local/state/cipher-sync-mcp/`) and refuses content
  that is older, unsigned where a signature was, or signed with another key. If you restore
  the server from a backup on purpose, delete that folder.
- **The configuration folder is read-only.** An agent cannot write to `.obsidian/`, so it
  cannot plant plugin code or change settings that Obsidian would trust.
- **The key lives where the bridge runs.** That machine can read the whole vault, so run the
  bridge on a machine you trust as much as your own devices. The notes an agent reads also
  go to the model behind it: that is the point of connecting one, and it is your choice which.
- **Keep the server at least as new as the bridge.** The bridge needs server 3.6.0 or newer.

## Repository layout

| Path | What it is |
|---|---|
| `src/`, `manifest.json` | The Obsidian plugin (TypeScript) |
| `test/` | Protocol test bench: real sync classes against an in-memory server |
| `server/` | The sync server (Java 21, Spring Boot, embedded H2) |
| `local-mcp/` | `cipher-sync-mcp`: the MCP server that gives AI agents the vault |
| `deploy/` | Scripts for running the server as a systemd service on Debian or Ubuntu |
| `docs/` | [Encryption design](docs/encryption-design.md) |

## Development

```bash
npm install
npm run dev     # rebuild main.js on change
npm run lint    # the same rules the Obsidian directory checks
npm test
npm run build
```

Copy `main.js`, `manifest.json` and `styles.css` into `<vault>/.obsidian/plugins/cipher-sync/` to try a build.

The server builds with `mvn verify` in `server/`.

## License

[MIT](LICENSE)
