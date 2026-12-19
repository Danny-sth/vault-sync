import { App } from 'obsidian';

/**
 * Centralized filtering logic for the plugin.
 * Determines which files should be synced and which should be skipped.
 */
export class SyncFilter {
  /** Name of the vault's configuration folder (`Vault#configDir`), set once at startup. */
  private static configDir = '';

  static setConfigDir(configDir: string): void {
    this.configDir = configDir;
  }

  /**
   * Whether program code in the configuration folder (plugins' `main.js`) is synced.
   * Off by default: synced code is run by Obsidian on every other device with the user's
   * rights, so one compromised device, or anything else that holds the vault key, would run
   * its code on all of them. Plugins are installed on each device from the directory instead.
   */
  private static syncCode = false;

  static setSyncCode(syncCode: boolean): void {
    this.syncCode = syncCode;
  }

  /**
   * True for program code in the configuration folder: any script, and the files of a plugin's
   * release (`main.js`, `manifest.json`, `styles.css`). The release goes as one piece: a manifest
   * synced without its `main.js` makes Obsidian load a plugin that is not there ("Failed to load
   * plugin"), and a newer manifest next to older code makes it skip the update of that code.
   */
  static isCode(path: string): boolean {
    if (!this.isConfigPath(path)) return false;
    if (/\.(js|mjs|cjs)$/i.test(path)) return true;
    return this.isPluginRelease(path);
  }

  /** True for `manifest.json` or `styles.css` at the top of a plugin's folder. */
  private static isPluginRelease(path: string): boolean {
    if (!this.isPluginPath(path)) return false;
    const rest = path.slice(`${this.configDir}/plugins/`.length).split('/');
    return rest.length === 2 && (rest[1] === 'manifest.json' || rest[1] === 'styles.css');
  }

  /** True for any path inside the configuration folder. */
  static isConfigPath(path: string): boolean {
    return path.startsWith(`${this.configDir}/`);
  }

  /** True for any path inside the configuration folder's `plugins/` directory. */
  static isPluginPath(path: string): boolean {
    return path.startsWith(`${this.configDir}/plugins/`);
  }

  /** Files in the configuration folder that are unique per device: never synced. */
  private static readonly DEVICE_SPECIFIC_FILES = new Set<string>([
    'workspace.json',
    'workspace-mobile.json',
  ]);

  /**
   * Prefixes inside the configuration folder that hold device-local caches, large
   * assets, and this plugin's own code and settings: never synced. The plugin does not
   * sync itself because updates come from the community directory.
   */
  private static readonly DEVICE_SPECIFIC_PREFIXES = [
    'icons/',
    'file-recovery/',
    'cache',
    'plugins/cipher-sync/',
  ];

  /**
   * Patterns to exclude from sync (matched via includes()).
   */
  private static readonly EXCLUDE_PATTERNS = [
    // Obsidian's trash is DEVICE-LOCAL by definition. Syncing it kept deleted junk
    // alive server-side for months and every glitch resurrected it on all devices;
    // worse, a tombstone applied to a diverged .trash file saved a conflict copy
    // INTO the same synced .trash — a self-feeding loop (incident 2026-07-09).
    '.trash/',
    '.git/',
    '.DS_Store',
    'Thumbs.db',
    '.tmp',
    '.temp',
    '_sync_debug',
    'PLUGIN-DEBUG',
    'SYNC-DEBUG',
    'PLUGIN-LOADED-MARKER',
    '.sync-conflict-',
    '.idea/',
    '.smart-env/',
    'node_modules/',
  ];

  /**
   * Check if a path should be synced.
   * Handles both vault-indexed files and .obsidian/* paths.
   */
  static shouldSync(path: string): boolean {
    if (SyncFilter.isConfigPath(path)) {
      return !this.isDeviceSpecific(path) && !this.matchesExcludePattern(path) && (this.syncCode || !this.isCode(path));
    }

    return !this.matchesExcludePattern(path);
  }

  /**
   * Check if path matches any exclude pattern.
   *
   * For extension-like patterns (start with '.' and contain no '/'), we do a
   * word-boundary check: the character immediately after the match must be
   * end-of-string, another '.', or '/'. This prevents false positives like
   * '.temp' inadvertently excluding 'note.template.md' or '.temporary.txt'.
   */
  private static matchesExcludePattern(path: string): boolean {
    for (const pattern of this.EXCLUDE_PATTERNS) {
      if (!path.includes(pattern)) continue;

      // Extension patterns need a tighter check to avoid substring false matches.
      if (pattern.startsWith('.') && !pattern.includes('/')) {
        let idx = path.indexOf(pattern);
        while (idx !== -1) {
          const after = idx + pattern.length;
          const charAfter = after < path.length ? path[after] : '';
          if (!charAfter || charAfter === '.' || charAfter === '/') {
            return true;
          }
          idx = path.indexOf(pattern, idx + 1);
        }
        continue;
      }

      return true;
    }
    return false;
  }

  /**
   * Check if a file is device-specific (should never sync).
   */
  static isDeviceSpecific(path: string): boolean {
    if (!this.isConfigPath(path)) {
      return false;
    }
    const relative = path.slice(this.configDir.length + 1);
    return this.DEVICE_SPECIFIC_FILES.has(relative)
      || this.DEVICE_SPECIFIC_PREFIXES.some(prefix => relative.startsWith(prefix));
  }

  /**
   * Filter for vault-indexed files only (excludes .obsidian/*).
   * Used by FileWatcher for vault file scanning.
   */
  static shouldWatchVaultFile(path: string): boolean {
    if (SyncFilter.isConfigPath(path)) {
      return false;
    }
    return this.shouldSync(path);
  }

  /**
   * Recursively list every file under .obsidian/ via adapter API.
   */
  static async listObsidianFiles(app: App): Promise<string[]> {
    return this.listFilesInDir(app, this.configDir);
  }

  /**
   * List all hidden directories that should be synced (e.g., .trash).
   */
  static async listHiddenDirs(app: App): Promise<string[]> {
    const result: string[] = [];
    try {
      const listing = await app.vault.adapter.list('');
      for (const folder of listing.folders) {
        if (folder.startsWith('.') && !this.matchesExcludePattern(folder + '/')) {
          result.push(folder);
        }
      }
    } catch (e) {
      this.noteListingError('<vault root>', e);
    }
    return result;
  }

  /**
   * List all files in hidden directories (e.g., .trash).
   */
  static async listHiddenFiles(app: App): Promise<string[]> {
    const dirs = await this.listHiddenDirs(app);
    const allFiles: string[] = [];

    for (const dir of dirs) {
      if (dir === this.configDir) continue;
      const files = await this.listFilesInDir(app, dir);
      allFiles.push(...files);
    }

    return allFiles;
  }

  /**
   * List ALL hidden files in the vault, including those inside regular directories.
   * This catches files that app.vault.getFiles() misses (hidden files like .trashed-*, temp files).
   */
  static async listAllHiddenFilesInVault(app: App): Promise<string[]> {
    const result: string[] = [];
    const vaultFiles = new Set(app.vault.getFiles().map(f => f.path));
    const stack: string[] = [''];

    while (stack.length > 0) {
      const dir = stack.pop()!;
      try {
        const listing = await app.vault.adapter.list(dir);

        for (const file of listing.files) {
          if (vaultFiles.has(file)) continue;
          if (SyncFilter.isConfigPath(file)) continue;
          if (this.shouldSync(file)) {
            result.push(file);
          }
        }

        for (const subdir of listing.folders) {
          if (this.matchesExcludePattern(subdir + '/')) continue;
          stack.push(subdir);
        }
      } catch (e) {
        this.noteListingError(dir, e);
      }
    }

    return result;
  }

  /**
   * Marker file name for empty folders.
   */
  private static readonly FOLDER_MARKER = '.folder-marker';

  /**
   * Ensure empty folders have marker files and non-empty folders don't.
   * Returns list of created/deleted marker paths for sync.
   * @param tombstonePaths - Set of paths that server has marked as deleted (tombstones).
   *                         We skip creating markers for folders whose markers are in this set.
   */
  static async syncEmptyFolderMarkers(app: App, tombstonePaths?: Set<string>): Promise<{ created: string[]; deleted: string[] }> {
    const created: string[] = [];
    const deleted: string[] = [];
    const stack: string[] = [''];

    while (stack.length > 0) {
      const dir = stack.pop()!;
      try {
        const listing = await app.vault.adapter.list(dir);

        for (const subdir of listing.folders) {
          if (this.matchesExcludePattern(subdir + '/')) continue;
          if (subdir === this.configDir) continue;
          stack.push(subdir);
        }

        const realFiles = listing.files.filter(f => !f.endsWith(this.FOLDER_MARKER));
        const hasSubdirs = listing.folders.length > 0;
        const markerPath = dir ? `${dir}/${this.FOLDER_MARKER}` : this.FOLDER_MARKER;
        const markerExists = listing.files.includes(markerPath);

        if (realFiles.length === 0 && !hasSubdirs && dir !== '') {
          if (!markerExists && !tombstonePaths?.has(markerPath)) {
            await app.vault.adapter.write(markerPath, '');
            created.push(markerPath);
          }
        } else if (markerExists) {
          await app.vault.adapter.remove(markerPath);
          deleted.push(markerPath);
        }
      } catch (e) {
        console.error(`[SyncFilter] syncEmptyFolderMarkers failed for ${dir}:`, e);
      }
    }

    return { created, deleted };
  }

  /**
   * Directory listings that failed since the last {@link resetListingErrors}. A failed
   * listing means the local file inventory is INCOMPLETE — callers that infer deletions
   * from local absence (full-sync reconcile) must check this and skip those inferences,
   * or an I/O hiccup would classify live files as deleted.
   */
  private static listingErrors = 0;

  static resetListingErrors(): void {
    this.listingErrors = 0;
  }

  static getListingErrors(): number {
    return this.listingErrors;
  }

  private static noteListingError(dir: string, e: unknown): void {
    this.listingErrors++;
    console.error(`[SyncFilter] list failed for ${dir}:`, e);
  }

  /**
   * Recursively list every file under a directory via adapter API.
   */
  static async listFilesInDir(app: App, rootDir: string): Promise<string[]> {
    const result: string[] = [];
    const stack: string[] = [rootDir];

    while (stack.length > 0) {
      const dir = stack.pop()!;
      try {
        const listing = await app.vault.adapter.list(dir);
        for (const file of listing.files) {
          if (this.shouldSync(file)) {
            result.push(file);
          }
        }
        for (const subdir of listing.folders) {
          stack.push(subdir);
        }
      } catch (e) {
        this.noteListingError(dir, e);
      }
    }

    return result;
  }
}
