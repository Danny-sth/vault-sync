#!/usr/bin/env node
// Local stdio MCP server for the encrypted vault: runs on your computer and decrypts there.
// Bridges Claude Code (stdio) to the remote vault-sync MCP endpoint (streamable HTTP,
// static bearer): blobs travel encrypted, key never leaves this machine / the VPS.
//
// Tools: vault_read / vault_write / vault_write_file / vault_read_file / vault_edit / vault_append / vault_delete / vault_list / vault_search.
// Credentials: ~/.config/vault-sync/key.txt (VAULT_PASSPHRASE/VAULT_SALT_B64 lines, same
// format as /root/vault-sync-key.txt) and ~/.config/vault-sync/mcp-token.
// VAULT_MCP_URL is required: the address of the server's /mcp endpoint.
// Env overrides: VAULT_MCP_TOKEN, VAULT_PASSPHRASE, VAULT_SALT_B64, VAULT_EDGE_TOKEN.
import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createHash } from 'node:crypto';
import { deriveKey, encryptBlob, decryptBlob, encryptPath, decryptPath, deletionProof, versionMac } from '../server/scripts/vault-crypto.mjs';

const CONFIG_DIR = join(homedir(), '.config', 'vault-sync');
const UPSTREAM_URL = process.env.VAULT_MCP_URL;
if (!UPSTREAM_URL) throw new Error('VAULT_MCP_URL is not set: the address of the server\'s /mcp endpoint');

function loadKey() {
  let pass = process.env.VAULT_PASSPHRASE, salt = process.env.VAULT_SALT_B64;
  const file = join(CONFIG_DIR, 'key.txt');
  if ((!pass || !salt) && existsSync(file)) {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const m = /^(\w+)=(.*)$/.exec(line.trim());
      if (m && m[1] === 'VAULT_PASSPHRASE') pass = m[2];
      if (m && m[1] === 'VAULT_SALT_B64') salt = m[2];
    }
  }
  if (!pass || !salt) throw new Error('no vault key (~/.config/vault-sync/key.txt or VAULT_PASSPHRASE/VAULT_SALT_B64)');
  return deriveKey(pass, Buffer.from(salt, 'base64'));
}

function loadToken() {
  if (process.env.VAULT_MCP_TOKEN) return process.env.VAULT_MCP_TOKEN;
  const file = join(CONFIG_DIR, 'mcp-token');
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  throw new Error('no MCP token (~/.config/vault-sync/mcp-token or VAULT_MCP_TOKEN)');
}

// Optional token for a reverse proxy that guards the server with its own X-Auth-Token check.
// The Bearer above is the server's own MCP auth behind it.
function loadEdgeToken() {
  if (process.env.VAULT_EDGE_TOKEN) return process.env.VAULT_EDGE_TOKEN;
  const file = join(CONFIG_DIR, 'edge-token');
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  return null;
}

const key = loadKey();
const token = loadToken();
const edgeToken = loadEdgeToken();

// Lazy upstream connection: don't fail server startup if the VPS is unreachable.
let upstream = null;
async function getUpstream() {
  if (upstream) return upstream;
  const client = new Client({ name: 'vault-local-mcp', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(UPSTREAM_URL), {
    requestInit: { headers: { Authorization: `Bearer ${token}`, ...(edgeToken ? { 'X-Auth-Token': edgeToken } : {}) } },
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

/** A path a tool may write to or delete. Obsidian's configuration folder is off limits: plugin
 *  code and settings there are run and trusted by the app, and this bridge is driven by an AI. */
function checkWritablePath(p) {
  const real = checkPath(p);
  if (real === '.obsidian' || real.startsWith('.obsidian/')) throw new Error('the configuration folder is read-only through this bridge: ' + real);
  return real;
}

function checkPath(p) {
  p = (p || '').replace(/\\/g, '/');
  if (!p || p.includes('..') || p.startsWith('/')) throw new Error('invalid vault path: ' + p);
  return p;
}

async function listPaths(prefix, sinceMs) {
  const r = await call('list_blobs', {});
  const out = [];
  for (const b of r.blobs || []) {
    if (sinceMs && !(b.mtime > sinceMs)) continue;
    let real; try { real = decryptPath(key, b.path); } catch { continue; }
    if (prefix && !real.startsWith(prefix)) continue;
    out.push({ path: real, mtime: b.mtime });
  }
  // With `since` the newest come first, since freshness is the point of the query. Without it: alphabetical.
  out.sort(sinceMs ? (a, b) => b.mtime - a.mtime : (a, b) => a.path.localeCompare(b.path));
  return out.map((o) => o.path);
}

const text = (s) => ({ content: [{ type: 'text', text: s }] });

const server = new McpServer({ name: 'vault', version: '1.0.0' });

server.registerTool('vault_read', {
  description: 'Read a note from the Obsidian vault (decrypted plaintext). Path is the real vault path, e.g. "Projects/Roadmap.md".',
  inputSchema: { path: z.string().describe('Vault path, e.g. "Daily/08.07.2026.md"') },
}, async ({ path }) => {
  const real = checkPath(path);
  const r = await call('get_blob', { path: encryptPath(key, real) });
  if (!r.success) throw new Error('not found: ' + real);
  return text(decryptBlob(key, real, Buffer.from(r.blobBase64, 'base64')).toString('utf8'));
});

/**
 * Stores a blob with a version stamp (see versionMac): devices refuse content whose stamp is
 * missing or not above the version they have seen. The server answers "stale version N" when
 * the path is already at N or higher — then the stamp is made again above N.
 */
async function putBlob(real, blob) {
  const path = encryptPath(key, real);
  const hash = createHash('sha256').update(blob).digest('hex');
  let version = Date.now();
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await call('put_blob', { path, blobBase64: blob.toString('base64'), version, versionMac: versionMac(key, path, hash, version) });
    if (r.success) return;
    const stale = /^stale version (\d+)$/.exec(r.error || '');
    if (!stale) throw new Error('write failed: ' + (r.error || 'unknown'));
    version = Number(stale[1]) + 1;
  }
  throw new Error('write failed: the version kept moving');
}

server.registerTool('vault_write', {
  description: 'Write (create or overwrite) a note in the Obsidian vault. Content is encrypted locally before upload and syncs to all devices.',
  inputSchema: { path: z.string(), content: z.string() },
}, async ({ path, content }) => {
  const real = checkWritablePath(path);
  const blob = encryptBlob(key, real, Buffer.from(content, 'utf8'));
  await putBlob(real, blob);
  return text(`ok: ${real} (${Buffer.byteLength(content)} bytes)`);
});

server.registerTool('vault_write_file', {
  description: 'Write a binary file (screenshot, image, pdf) into the Obsidian vault. Content is base64 — the caller reads the file itself, so raw bytes never travel through a model context. Encrypted locally like any note and synced to all devices.',
  inputSchema: {
    path: z.string().describe('Vault path with extension, e.g. "crypto/mentor/trades/attachments/2026-09-23.jpg"'),
    content_base64: z.string().describe('File bytes, base64'),
  },
}, async ({ path, content_base64 }) => {
  const real = checkWritablePath(path);
  const bytes = Buffer.from(content_base64, 'base64');
  if (!bytes.length) throw new Error('empty file: ' + real);
  const blob = encryptBlob(key, real, bytes);
  await putBlob(real, blob);
  return text(`ok: ${real} (${bytes.length} bytes)`);
});

server.registerTool('vault_read_file', {
  description: 'Read a binary file (image, pdf) from the Obsidian vault as base64 \u2014 the counterpart of vault_write_file. For services that forward the bytes themselves (e.g. send an attachment to a chat); not for model context.',
  inputSchema: { path: z.string().describe('Vault path with extension, e.g. "crypto/mentor/trades/attachments/2026-09-23.jpg"') },
}, async ({ path }) => {
  const real = checkPath(path);
  const r = await call('get_blob', { path: encryptPath(key, real) });
  if (!r.success) throw new Error('not found: ' + real);
  return text(decryptBlob(key, real, Buffer.from(r.blobBase64, 'base64')).toString('base64'));
});

server.registerTool('vault_append', {
  description: 'Append text to an existing vault note (creates it if missing).',
  inputSchema: { path: z.string(), content: z.string() },
}, async ({ path, content }) => {
  const real = checkWritablePath(path);
  let full = Buffer.from(content, 'utf8');
  const cur = await call('get_blob', { path: encryptPath(key, real) });
  if (cur.success) full = Buffer.concat([decryptBlob(key, real, Buffer.from(cur.blobBase64, 'base64')), full]);
  const blob = encryptBlob(key, real, full);
  await putBlob(real, blob);
  return text(`ok: ${real} (now ${full.length} bytes)`);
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
  const real = checkWritablePath(path);
  if (!old_string) throw new Error('old_string required');
  if (old_string === new_string) throw new Error('old_string and new_string are identical: nothing to change');
  const cur = await call('get_blob', { path: encryptPath(key, real) });
  if (!cur.success) throw new Error('not found: ' + real);
  const content = decryptBlob(key, real, Buffer.from(cur.blobBase64, 'base64')).toString('utf8');
  const count = content.split(old_string).length - 1;
  if (count === 0) throw new Error(`old_string not found in ${real}: ${old_string.slice(0, 60)}…`);
  if (count > 1 && !replace_all) throw new Error(`old_string is not unique (${count} matches): extend the fragment or pass replace_all=true`);
  // Replace through a function: JS reads a string new_string as a pattern ($`, $', $&, $1),
  // and a `$`` in an edit once inserted the whole text before the match and doubled a note.
  const updated = replace_all ? content.split(old_string).join(new_string) : content.replace(old_string, () => new_string);
  const blob = encryptBlob(key, real, Buffer.from(updated, 'utf8'));
  await putBlob(real, blob);
  return text(`ok: ${real}: ${replace_all ? count : 1} replacement(s), now ${Buffer.byteLength(updated)} bytes. The rest of the note is untouched.`);
});

server.registerTool('vault_delete', {
  description: 'Delete a note from the Obsidian vault.',
  inputSchema: { path: z.string() },
}, async ({ path }) => {
  const real = checkWritablePath(path);
  // The deletion is signed with the vault key, so devices apply it as the user's own act
  // (an unsigned mass deletion is held back by the plugin as a possible server fault).
  const encPath = encryptPath(key, real);
  const current = await call('get_blob', { path: encPath });
  if (!current.success) throw new Error('delete failed: ' + (current.error || 'not found'));
  const hash = createHash('sha256').update(Buffer.from(current.blobBase64, 'base64')).digest('hex');
  const r = await call('delete_blob', { path: encPath, proof: deletionProof(key, encPath, hash), hash });
  if (!r.success) throw new Error('delete failed: ' + (r.error || 'unknown'));
  return text('deleted: ' + real);
});

server.registerTool('vault_list', {
  description: 'List vault note paths, optionally filtered by a path prefix like "Coding/" or "Daily/". ' +
    'With `since` (Unix ms), returns only notes modified after that time, newest first — use this to ' +
    'see what actually changed instead of re-reading the whole vault.',
  inputSchema: { prefix: z.string().optional(), since: z.number().optional() },
}, async ({ prefix, since }) => {
  const paths = await listPaths(prefix || '', since);
  return text(paths.length ? paths.join('\n') : '(empty)');
});

// Search goes by words, not by an exact substring: the question is a phrase ("where does the
// author live") and the note says it differently ("now lives in São Paulo"). Diacritics are
// stripped, so "São Paulo" and "Sao Paulo" are the same words.
const CYR = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ж: 'zh', з: 'z', и: 'i', й: 'i',
  к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h',
  ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };

// One spelling for comparison: no case, no diacritics (ё → е, ó → o), and Cyrillic written
// in Latin letters, so a query in either script finds a note in the other.
const fold = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[\u0430-\u044f]/g, (ch) => (ch in CYR ? CYR[ch] : ch));
const wordsOf = (s) => fold(s).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2);

function matchLines(plain, words) {
  const scored = [];
  for (const line of plain.split('\n')) {
    const folded = fold(line);
    const hits = words.filter((w) => folded.includes(w)).length;
    if (hits) scored.push({ hits, line: line.trim() });
  }
  scored.sort((a, b) => b.hits - a.hits);
  return scored;
}

server.registerTool('vault_search', {
  description: 'Full-text search over vault notes by words (case- and accent-insensitive; a note matches when all query words occur in it, in any order or form of the line). Optionally limit to a path prefix. Downloads and decrypts each candidate note, so prefer narrow prefixes.',
  inputSchema: { query: z.string(), prefix: z.string().optional() },
}, async ({ query, prefix }) => {
  const words = wordsOf(query);
  if (!words.length) return text('no matches');
  const paths = (await listPaths(prefix || '')).filter((p) => p.endsWith('.md'));
  // The question is a phrase and the note uses its own words, so requiring every word would
  // miss it. Words are weighted instead: a rare query word says more about a note than one
  // found almost everywhere. Matches are collected first and ranked afterwards.
  const found = [];
  const seen = new Map(words.map((w) => [w, 0]));
  for (const real of paths) {
    const hit = new Set(words.filter((w) => fold(real).includes(w)));
    const times = new Map([...hit].map((w) => [w, 2]));
    let lines = [];
    if (hit.size !== words.length) {
      const r = await call('get_blob', { path: encryptPath(key, real) });
      if (!r.success) continue;
      let plain; try { plain = decryptBlob(key, real, Buffer.from(r.blobBase64, 'base64')).toString('utf8'); } catch { continue; }
      const folded = fold(plain);
      for (const w of words) {
        const count = folded.split(w).length - 1;
        if (count) { hit.add(w); times.set(w, count); }
      }
      if (!hit.size) continue;
      lines = matchLines(plain, words).slice(0, 3).map(({ line }) => `${real}: ${line.slice(0, 200)}`);
    }
    if (!lines.length) lines = [`${real} (path match)`];
    for (const w of hit) seen.set(w, seen.get(w) + 1);
    found.push({ words: hit, times, lines });
  }
  // A word weighs more the fewer notes contain it, and a note ranks higher the more often
  // the word occurs in it.
  const weight = (w) => 1 / Math.log(1 + (seen.get(w) || 1));
  for (const f of found) {
    f.score = [...f.words].reduce(
      (sum, w) => sum + weight(w) * (1 + Math.log(f.times.get(w) || 1)),
      0,
    );
  }
  found.sort((a, b) => b.score - a.score);
  const hits = found.flatMap((f) => f.lines).slice(0, 40);
  return text(hits.length ? hits.join('\n') : 'no matches');
});

await server.connect(new StdioServerTransport());
