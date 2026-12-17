// The vault as an agent sees it: real paths and plaintext on this side, encrypted paths and
// blobs on the server's side. `call(name, args)` reaches the server's blob tools (get_blob,
// put_blob, list_blobs, delete_blob); `versions` remembers the highest version of each path
// this bridge has seen, which is what lets it refuse a rollback.
import { createHash } from 'node:crypto';
import { encryptBlob, decryptBlob, encryptPath, decryptPath, deletionProof, versionMac } from './vault-crypto.mjs';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function checkPath(p) {
  p = (p || '').replace(/\\/g, '/');
  if (!p || p.startsWith('/') || p.split('/').includes('..')) throw new Error('invalid vault path: ' + p);
  return p;
}

/** A path a tool may write to or delete. Obsidian's configuration folder is off limits: plugin
 *  code and settings there are run and trusted by the app, and this bridge is driven by an AI. */
function checkWritablePath(p) {
  const real = checkPath(p);
  if (real === '.obsidian' || real.startsWith('.obsidian/')) throw new Error('the configuration folder is read-only through this bridge: ' + real);
  return real;
}

// Search goes by words, not by an exact substring: the question is a phrase ("where does the
// author live") and the note says it differently ("now lives in São Paulo").
const CYR = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ж: 'zh', з: 'z', и: 'i', й: 'i',
  к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h',
  ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };

// One spelling for comparison: no case, no diacritics (ё → е, ó → o), and Cyrillic written
// in Latin letters, so a query in either script finds a note in the other.
const fold = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[а-я]/g, (ch) => (ch in CYR ? CYR[ch] : ch));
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

/** Raised when the server hands out content this bridge must not trust. */
export class RefusedVersion extends Error {}

/**
 * @param {{ key: Buffer, call: (name: string, args: object) => Promise<any>,
 *           versions: { get(encPath: string): { version: number, hash: string } | undefined,
 *                       set(encPath: string, seen: { version: number, hash: string }): void } }} deps
 */
export function createVault({ key, call, versions }) {
  /**
   * The same rule a device applies: content is taken only with a stamp made with the vault key,
   * and never one older than what was seen. A server (or whoever took it over) can therefore
   * neither forge a note nor quietly bring back an old version of it.
   */
  function accept(real, encPath, blob, version, mac) {
    const hash = sha256(blob);
    const seen = versions.get(encPath);
    if (!version || !mac) {
      if (!seen) return; // written before versions were stamped
      throw new RefusedVersion(`${real}: the server returned content without a version stamp, though version ${seen.version} was seen before. Either the server is older than 3.6.0 (update it) or it is not to be trusted.`);
    }
    if (mac !== versionMac(key, encPath, hash, version)) {
      throw new RefusedVersion(`${real}: the version stamp was not made with the vault key`);
    }
    if (seen && (version < seen.version || (version === seen.version && hash !== seen.hash))) {
      throw new RefusedVersion(`${real}: the server returned version ${version}, older than version ${seen.version} seen before (a rollback)`);
    }
    if (!seen || version > seen.version) versions.set(encPath, { version, hash });
  }

  /** The current content of a path, checked and decrypted; null where the path does not exist. */
  async function open(real) {
    const encPath = encryptPath(key, real);
    const r = await call('get_blob', { path: encPath });
    if (!r.success) return null;
    const blob = Buffer.from(r.blobBase64, 'base64');
    accept(real, encPath, blob, r.version, r.versionMac);
    return { encPath, blob, plain: decryptBlob(key, real, blob) };
  }

  /**
   * Stores content with a version stamp. The server answers "stale version N" when the path is
   * already at N or higher (another writer got there first): the stamp is then made above N.
   */
  async function store(real, plain) {
    const encPath = encryptPath(key, real);
    const blob = encryptBlob(key, real, plain);
    const hash = sha256(blob);
    let version = Math.max(Date.now(), (versions.get(encPath)?.version ?? 0) + 1);
    for (let attempt = 0; attempt < 3; attempt++) {
      const r = await call('put_blob', { path: encPath, blobBase64: blob.toString('base64'), version, versionMac: versionMac(key, encPath, hash, version) });
      if (r.success) {
        versions.set(encPath, { version, hash });
        return;
      }
      const stale = /^stale version (\d+)$/.exec(r.error || '');
      if (!stale) throw new Error('write failed: ' + (r.error || 'unknown'));
      version = Number(stale[1]) + 1;
    }
    throw new Error('write failed: the version kept moving');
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

  return {
    /** @returns {Promise<Buffer>} */
    async read(path) {
      const real = checkPath(path);
      const cur = await open(real);
      if (!cur) throw new Error('not found: ' + real);
      return cur.plain;
    },

    async write(path, bytes) {
      const real = checkWritablePath(path);
      await store(real, bytes);
      return real;
    },

    /** @returns {Promise<{ path: string, size: number }>} */
    async append(path, bytes) {
      const real = checkWritablePath(path);
      const cur = await open(real);
      const full = cur ? Buffer.concat([cur.plain, bytes]) : bytes;
      await store(real, full);
      return { path: real, size: full.length };
    },

    /** Replaces an exact fragment and leaves the rest of the note as it is. */
    async edit(path, oldString, newString, replaceAll = false) {
      const real = checkWritablePath(path);
      if (!oldString) throw new Error('old_string required');
      if (oldString === newString) throw new Error('old_string and new_string are identical: nothing to change');
      const cur = await open(real);
      if (!cur) throw new Error('not found: ' + real);
      const content = cur.plain.toString('utf8');
      const count = content.split(oldString).length - 1;
      if (count === 0) throw new Error(`old_string not found in ${real}: ${oldString.slice(0, 60)}…`);
      if (count > 1 && !replaceAll) throw new Error(`old_string is not unique (${count} matches): extend the fragment or pass replace_all=true`);
      // Replace through a function: JS reads a string new_string as a pattern ($`, $', $&, $1),
      // and a `$`` in an edit once inserted the whole text before the match and doubled a note.
      const updated = replaceAll ? content.split(oldString).join(newString) : content.replace(oldString, () => newString);
      const bytes = Buffer.from(updated, 'utf8');
      await store(real, bytes);
      return { path: real, replaced: replaceAll ? count : 1, size: bytes.length };
    },

    async remove(path) {
      const real = checkWritablePath(path);
      const cur = await open(real);
      if (!cur) throw new Error('delete failed: not found: ' + real);
      // The deletion is signed with the vault key, so devices apply it as the user's own act
      // (an unsigned mass deletion is held back by the plugin as a possible server fault).
      const hash = sha256(cur.blob);
      const r = await call('delete_blob', { path: cur.encPath, proof: deletionProof(key, cur.encPath, hash), hash });
      if (!r.success) throw new Error('delete failed: ' + (r.error || 'unknown'));
      return real;
    },

    list(prefix = '', sinceMs) {
      return listPaths(prefix, sinceMs);
    },

    /** Up to 40 lines of "path: matching line", best notes first. */
    async search(query, prefix = '') {
      const words = wordsOf(query);
      if (!words.length) return [];
      const paths = (await listPaths(prefix)).filter((p) => p.endsWith('.md'));
      // The question is a phrase and the note uses its own words, so requiring every word would
      // miss it. Words are weighted instead: a rare query word says more about a note than one
      // found almost everywhere. Matches are collected first and ranked afterwards.
      const found = [];
      const refused = [];
      const seen = new Map(words.map((w) => [w, 0]));
      for (const real of paths) {
        const hit = new Set(words.filter((w) => fold(real).includes(w)));
        const times = new Map([...hit].map((w) => [w, 2]));
        let lines = [];
        if (hit.size !== words.length) {
          let plain;
          try {
            const cur = await open(real);
            if (!cur) continue;
            plain = cur.plain.toString('utf8');
          } catch (e) {
            if (e instanceof RefusedVersion) refused.push(real);
            continue;
          }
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
        f.score = [...f.words].reduce((sum, w) => sum + weight(w) * (1 + Math.log(f.times.get(w) || 1)), 0);
      }
      found.sort((a, b) => b.score - a.score);
      const hits = found.flatMap((f) => f.lines).slice(0, 40);
      if (refused.length) hits.push(`(${refused.length} note(s) left out: the server returned a version this bridge refuses, e.g. ${refused[0]})`);
      return hits;
    },

    /** How many of the server's paths this key opens: the check that the key is the vault's. */
    async probe() {
      const r = await call('list_blobs', {});
      const blobs = r.blobs || [];
      let opened = 0;
      for (const b of blobs) {
        try { decryptPath(key, b.path); opened++; } catch { /* another key's path */ }
      }
      return { total: blobs.length, opened };
    },
  };
}
