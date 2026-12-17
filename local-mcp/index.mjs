#!/usr/bin/env node
// Cipher Sync MCP: gives an AI agent the notes of an end-to-end encrypted Cipher Sync vault.
//
// It runs next to the agent as a stdio MCP server and holds the vault key. Towards the agent
// it speaks in real paths and plaintext; towards the sync server (its /mcp endpoint, streamable
// HTTP with a bearer token) only in encrypted paths and blobs. The server never sees a note.
//
// Settings: see config.mjs, or run with --help.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { deriveKey } from './vault-crypto.mjs';
import { ConfigError, loadConfig, openVersions } from './config.mjs';
import { createVault } from './vault.mjs';

const VERSION = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;

const HELP = `cipher-sync-mcp ${VERSION}
Gives an AI agent the notes of an end-to-end encrypted Cipher Sync vault, over MCP (stdio).

Usage:
  cipher-sync-mcp            run as an MCP server (this is what an agent starts)
  cipher-sync-mcp --check    connect, check the token and the key, and exit
  cipher-sync-mcp --version
  cipher-sync-mcp --help

Settings, as environment variables or as files in ~/.config/vault-sync:
  VAULT_MCP_URL      file mcp-url     address of the server's /mcp endpoint
  VAULT_MCP_TOKEN    file mcp-token   the server's MCP token
  VAULT_PASSPHRASE   file key.txt     the vault passphrase and salt, as in the plugin's
  VAULT_SALT_B64                      settings (lines VAULT_PASSPHRASE=... and VAULT_SALT_B64=...)
  VAULT_EDGE_TOKEN   file edge-token  optional: X-Auth-Token for a reverse proxy in front

Tools: vault_read, vault_write, vault_edit, vault_append, vault_delete, vault_list,
vault_search, vault_read_file, vault_write_file.
`;

const arg = process.argv[2];
if (arg === '--help' || arg === '-h') { process.stdout.write(HELP); process.exit(0); }
if (arg === '--version' || arg === '-v') { process.stdout.write(VERSION + '\n'); process.exit(0); }
if (arg && arg !== '--check') { process.stderr.write(`unknown option: ${arg}\n\n${HELP}`); process.exit(2); }

let config;
try {
  config = loadConfig(process.env, homedir());
} catch (e) {
  if (!(e instanceof ConfigError)) throw e;
  process.stderr.write(`cipher-sync-mcp: ${e.message}\n`);
  process.exit(2);
}

const key = deriveKey(config.passphrase, Buffer.from(config.salt, 'base64'));

// The connection to the server is made on first use, so the agent can start the bridge while
// the server is unreachable.
let upstream = null;
async function getUpstream() {
  if (upstream) return upstream;
  const client = new Client({ name: 'cipher-sync-mcp', version: VERSION });
  await client.connect(new StreamableHTTPClientTransport(new URL(config.url), {
    requestInit: { headers: { Authorization: `Bearer ${config.token}`, ...(config.edgeToken ? { 'X-Auth-Token': config.edgeToken } : {}) } },
  }));
  upstream = client;
  return upstream;
}

// The server restarted or the session expired (MCP: an unknown session answers 404 and the
// client must start a new one), or the connection dropped: reset the client and retry once.
const RECONNECT_RE = /Session not found|\b404\b|\b502\b|\b503\b|fetch failed|ECONNRESET|socket hang up|terminated/i;

async function resetUpstream() {
  const old = upstream;
  upstream = null;
  try { await old?.close(); } catch { /* the session is already gone */ }
}

async function call(name, args) {
  let res;
  try {
    res = await (await getUpstream()).callTool({ name, arguments: args });
  } catch (e) {
    if (!RECONNECT_RE.test(String(e?.message ?? e))) throw e;
    await resetUpstream();
    res = await (await getUpstream()).callTool({ name, arguments: args });
  }
  const text = res?.content?.[0]?.text;
  if (text == null) throw new Error(`upstream ${name}: empty result`);
  return JSON.parse(text);
}

const versions = openVersions(config.stateDir, config.url);
const vault = createVault({ key, call, versions });

if (arg === '--check') {
  const host = new URL(config.url).host;
  try {
    const { total, opened } = await vault.probe();
    if (total > 0 && opened * 2 < total) {
      process.stdout.write(`Connected to ${host}, but the key opens only ${opened} of ${total} file names: the passphrase or the salt is not this vault's.\n`);
      process.exit(1);
    }
    process.stdout.write(`Connected to ${host}. The key opens ${opened} of ${total} file names.\n`);
    process.exit(0);
  } catch (e) {
    const reason = String(e?.message ?? e);
    const hint = /\b401\b|unauthori[sz]ed/i.test(reason) ? ' (the token was refused)' : '';
    process.stdout.write(`Could not reach the vault at ${host}${hint}: ${reason}\n`);
    process.exit(1);
  }
}

const text = (s) => ({ content: [{ type: 'text', text: s }] });

const server = new McpServer({ name: 'cipher-sync', version: VERSION });

server.registerTool('vault_read', {
  description: 'Read a note from the Obsidian vault (decrypted plaintext). Path is the real vault path, e.g. "Projects/Roadmap.md".',
  inputSchema: { path: z.string().describe('Vault path, e.g. "Daily/08.07.2026.md"') },
}, async ({ path }) => text((await vault.read(path)).toString('utf8')));

server.registerTool('vault_write', {
  description: 'Write (create or overwrite) a note in the Obsidian vault. Content is encrypted locally before upload and syncs to all devices.',
  inputSchema: { path: z.string(), content: z.string() },
}, async ({ path, content }) => {
  const bytes = Buffer.from(content, 'utf8');
  return text(`ok: ${await vault.write(path, bytes)} (${bytes.length} bytes)`);
});

server.registerTool('vault_write_file', {
  description: 'Write a binary file (screenshot, image, pdf) into the Obsidian vault. Content is base64 — the caller reads the file itself, so raw bytes never travel through a model context. Encrypted locally like any note and synced to all devices.',
  inputSchema: {
    path: z.string().describe('Vault path with extension, e.g. "Attachments/2026-09-23.jpg"'),
    content_base64: z.string().describe('File bytes, base64'),
  },
}, async ({ path, content_base64 }) => {
  const bytes = Buffer.from(content_base64, 'base64');
  if (!bytes.length) throw new Error('empty file: ' + path);
  return text(`ok: ${await vault.write(path, bytes)} (${bytes.length} bytes)`);
});

server.registerTool('vault_read_file', {
  description: 'Read a binary file (image, pdf) from the Obsidian vault as base64 — the counterpart of vault_write_file. For services that forward the bytes themselves (e.g. send an attachment to a chat); not for model context.',
  inputSchema: { path: z.string().describe('Vault path with extension, e.g. "Attachments/2026-09-23.jpg"') },
}, async ({ path }) => text((await vault.read(path)).toString('base64')));

server.registerTool('vault_append', {
  description: 'Append text to an existing vault note (creates it if missing).',
  inputSchema: { path: z.string(), content: z.string() },
}, async ({ path, content }) => {
  const r = await vault.append(path, Buffer.from(content, 'utf8'));
  return text(`ok: ${r.path} (now ${r.size} bytes)`);
});

server.registerTool('vault_edit', {
  description: 'Edit a note by EXACT string replacement — changes ONLY the matched fragment, the rest of the note stays intact. This is THE tool for targeted edits to existing notes (safer than vault_write, which overwrites everything). old_string must match the current note text verbatim (read it first with vault_read); if it is not unique, extend it or pass replace_all=true.',
  inputSchema: {
    path: z.string().describe('Vault path, e.g. "Projects/Roadmap.md"'),
    old_string: z.string().describe('Exact existing fragment to replace (verbatim match)'),
    new_string: z.string().describe('Replacement text (empty string deletes the fragment)'),
    replace_all: z.boolean().optional().describe('Replace every occurrence (default false — old_string must be unique)'),
  },
}, async ({ path, old_string, new_string, replace_all }) => {
  const r = await vault.edit(path, old_string, new_string, replace_all);
  return text(`ok: ${r.path}: ${r.replaced} replacement(s), now ${r.size} bytes. The rest of the note is untouched.`);
});

server.registerTool('vault_delete', {
  description: 'Delete a note from the Obsidian vault.',
  inputSchema: { path: z.string() },
}, async ({ path }) => text('deleted: ' + await vault.remove(path)));

server.registerTool('vault_list', {
  description: 'List vault note paths, optionally filtered by a path prefix like "Coding/" or "Daily/". ' +
    'With `since` (Unix ms), returns only notes modified after that time, newest first — use this to ' +
    'see what actually changed instead of re-reading the whole vault.',
  inputSchema: { prefix: z.string().optional(), since: z.number().optional() },
}, async ({ prefix, since }) => {
  const paths = await vault.list(prefix, since);
  return text(paths.length ? paths.join('\n') : '(empty)');
});

server.registerTool('vault_search', {
  description: 'Full-text search over vault notes by words (case- and accent-insensitive; notes are ranked by how many of the query words they contain and how rare those words are). Optionally limit to a path prefix. Downloads and decrypts each candidate note, so prefer narrow prefixes.',
  inputSchema: { query: z.string(), prefix: z.string().optional() },
}, async ({ query, prefix }) => {
  const hits = await vault.search(query, prefix);
  return text(hits.length ? hits.join('\n') : 'no matches');
});

await server.connect(new StdioServerTransport());
