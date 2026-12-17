// Where the bridge takes its settings from, and where it keeps what it has seen.
//
// Every setting is an environment variable (the way an MCP client passes settings to a server
// it starts) or a file in the configuration folder, ~/.config/vault-sync by default:
//
//   VAULT_MCP_URL      or file mcp-url     address of the server's /mcp endpoint
//   VAULT_MCP_TOKEN    or file mcp-token   the server's MCP token
//   VAULT_PASSPHRASE,  or file key.txt     the vault passphrase and salt, as in the plugin's
//   VAULT_SALT_B64                         settings (lines VAULT_PASSPHRASE=… and VAULT_SALT_B64=…)
//   VAULT_EDGE_TOKEN   or file edge-token  optional: X-Auth-Token for a reverse proxy in front
//   VAULT_CONFIG_DIR                       another configuration folder
//   VAULT_STATE_DIR                        another folder for the versions the bridge has seen
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export class ConfigError extends Error {}

/** A secret kept in a file must be readable by its owner alone. */
function readSecretFile(file) {
  if (!existsSync(file)) return null;
  if (process.platform !== 'win32' && (statSync(file).mode & 0o077) !== 0) {
    throw new ConfigError(`${file} is readable by other users of this computer. Run: chmod 600 ${file}`);
  }
  return readFileSync(file, 'utf8').trim();
}

export function loadConfig(env, home) {
  const dir = env.VAULT_CONFIG_DIR || join(home, '.config', 'vault-sync');
  const fromFile = (name) => readSecretFile(join(dir, name));

  let passphrase = env.VAULT_PASSPHRASE;
  let salt = env.VAULT_SALT_B64;
  if (!passphrase || !salt) {
    for (const line of (fromFile('key.txt') ?? '').split('\n')) {
      const m = /^(\w+)=(.*)$/.exec(line.trim());
      if (m && m[1] === 'VAULT_PASSPHRASE') passphrase ||= m[2];
      if (m && m[1] === 'VAULT_SALT_B64') salt ||= m[2];
    }
  }
  const url = env.VAULT_MCP_URL || fromFile('mcp-url');
  const token = env.VAULT_MCP_TOKEN || fromFile('mcp-token');
  const edgeToken = env.VAULT_EDGE_TOKEN || fromFile('edge-token');

  const missing = [];
  if (!url) missing.push(`VAULT_MCP_URL: the address of the server's /mcp endpoint (or file ${join(dir, 'mcp-url')})`);
  if (!token) missing.push(`VAULT_MCP_TOKEN: the server's MCP token (or file ${join(dir, 'mcp-token')})`);
  if (!passphrase || !salt) missing.push(`VAULT_PASSPHRASE and VAULT_SALT_B64: the passphrase and salt from the plugin's settings (or file ${join(dir, 'key.txt')})`);
  if (missing.length) throw new ConfigError('Not configured:\n  ' + missing.join('\n  '));
  try { new URL(url); } catch { throw new ConfigError('VAULT_MCP_URL is not an address: ' + url); }

  const stateDir = env.VAULT_STATE_DIR || join(env.XDG_STATE_HOME || join(home, '.local', 'state'), 'cipher-sync-mcp');
  return { url, token, edgeToken: edgeToken || null, passphrase, salt, stateDir };
}

/**
 * The highest version of each path this bridge has seen, kept in a file so that a rollback is
 * noticed across restarts. One file per server address. Several bridges may run at once (one
 * per agent session), so a write first takes in what the others have saved. Where the folder
 * cannot be written the versions live for this run only.
 */
export function openVersions(stateDir, url) {
  const file = join(stateDir, `versions-${createHash('sha256').update(url).digest('hex').slice(0, 12)}.json`);
  const seen = new Map();

  function merge() {
    let saved;
    try { saved = JSON.parse(readFileSync(file, 'utf8')); } catch { return; }
    for (const [path, entry] of Object.entries(saved)) {
      const own = seen.get(path);
      if (!own || entry.version > own.version) seen.set(path, entry);
    }
  }
  merge();

  return {
    file,
    get: (encPath) => seen.get(encPath),
    set(encPath, entry) {
      seen.set(encPath, entry);
      try {
        merge();
        mkdirSync(stateDir, { recursive: true, mode: 0o700 });
        const tmp = `${file}.${process.pid}.tmp`;
        writeFileSync(tmp, JSON.stringify(Object.fromEntries(seen)), { mode: 0o600 });
        renameSync(tmp, file);
      } catch { /* a read-only home: remembered for this run only */ }
    },
  };
}
