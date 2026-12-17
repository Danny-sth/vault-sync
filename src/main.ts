import { Plugin, TFile } from 'obsidian';
import { SyncManager } from './sync/SyncManager';
import { CipherSyncSettings, DEFAULT_SETTINGS } from './types';
import { resolveSettings, SECRET_KEYS, secretId, withoutSecrets, type Secrets } from './settings';
import { CipherSyncSettingTab } from './settingsTab';
import { BRAND } from './ui/brand';
import { BrandNotice } from './ui/notice';

/** Delay before the first connection attempt, so Obsidian finishes loading the vault first. */
const AUTO_CONNECT_DELAY_MS = 2000;
/** Delay after the app becomes visible before checking the connection. */
const VISIBILITY_RECONNECT_DELAY_MS = 500;
/** How often a dropped connection is retried while auto connect is on. */
const RECONNECT_CHECK_INTERVAL_MS = 30000;

export default class CipherSyncPlugin extends Plugin {
  settings: CipherSyncSettings = DEFAULT_SETTINGS;
  syncManager: SyncManager | null = null;
  private statusBarItem: HTMLElement | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.addSettingTab(new CipherSyncSettingTab(this.app, this));

    this.statusBarItem = this.addStatusBarItem();
    this.updateStatusBar(false);

    this.addCommand({
      id: 'connect',
      name: 'Connect',
      callback: () => void this.connect(true),
    });
    this.addCommand({
      id: 'disconnect',
      name: 'Disconnect',
      callback: () => this.disconnect(),
    });
    this.addCommand({
      id: 'full-sync',
      name: 'Full sync',
      callback: () => void this.syncManager?.requestFullSync(),
    });
    this.addCommand({
      id: 'full-sync-apply-deletions',
      name: 'Full sync and apply deletions',
      callback: () => void this.syncManager?.requestFullSync(true),
    });
    this.addCommand({
      id: 'full-sync-accept-refused',
      name: 'Full sync and accept refused versions',
      callback: () => void this.syncManager?.requestFullSync(false, true),
    });

    this.syncManager = new SyncManager(this.app, this.settings);
    this.syncManager.onConnectionChange = (connected) => this.updateStatusBar(connected);
    await this.syncManager.init();

    this.registerEvent(
      this.app.vault.on('create', (file) => {
        if (file instanceof TFile) this.syncManager?.queueFileChange(file);
      })
    );
    this.registerEvent(
      this.app.vault.on('modify', (file) => {
        if (file instanceof TFile) this.syncManager?.queueFileChange(file);
      })
    );
    this.registerEvent(
      this.app.vault.on('delete', (file) => {
        if (file instanceof TFile) this.syncManager?.queueFileDelete(file.path);
      })
    );
    this.registerEvent(
      this.app.vault.on('rename', (file, oldPath) => {
        if (file instanceof TFile) this.syncManager?.queueFileRename(file, oldPath);
      })
    );

    if (this.settings.autoConnect && this.settings.token) {
      // Registered so that disabling the plugin within the delay cancels the timer
      // instead of connecting a destroyed SyncManager.
      this.registerInterval(window.setTimeout(() => void this.connect(), AUTO_CONNECT_DELAY_MS));
    }

    // Mobile operating systems suspend the socket in the background: catch up as soon
    // as the app is visible again.
    this.registerDomEvent(activeDocument, 'visibilitychange', () => {
      if (activeDocument.visibilityState !== 'visible' || !this.settings.autoConnect) return;
      this.registerInterval(window.setTimeout(() => {
        if (this.syncManager?.isConnected()) {
          void this.syncManager.requestIncrementalSync();
        } else {
          void this.connect();
        }
      }, VISIBILITY_RECONNECT_DELAY_MS));
    });

    this.registerInterval(
      window.setInterval(() => {
        if (this.settings.autoConnect && !this.syncManager?.isConnected()) {
          void this.connect();
        }
      }, RECONNECT_CHECK_INTERVAL_MS)
    );
  }

  onunload(): void {
    this.syncManager?.destroy();
  }

  /** Connects to the server. `byUser` is true when the user asked for it, false when the plugin tries by itself. */
  async connect(byUser = false): Promise<void> {
    if (!this.settings.token) {
      if (byUser) new BrandNotice(BRAND, 'warning', 'Set the server token in the plugin settings first.');
      return;
    }
    await this.syncManager?.connect(byUser);
  }

  disconnect(): void {
    this.syncManager?.disconnect();
    this.updateStatusBar(false);
    new BrandNotice(BRAND, 'info', 'Disconnected.');
  }

  private updateStatusBar(connected: boolean): void {
    if (!this.statusBarItem) return;
    this.statusBarItem.setText(connected ? '🟢 Sync' : '🔴 Sync');
    this.statusBarItem.setAttribute('aria-label', connected ? 'Cipher Sync: connected' : 'Cipher Sync: disconnected');
  }

  async loadSettings(): Promise<void> {
    const stored = (await this.loadData()) as Partial<CipherSyncSettings> | null;
    const secrets: Partial<Secrets> = {};
    for (const key of SECRET_KEYS) secrets[key] = this.app.secretStorage.getSecret(secretId(key)) ?? undefined;
    const { settings, save } = resolveSettings(stored, secrets);
    this.settings = settings;
    if (save) {
      await this.saveSettings();
      if (stored?.deviceId && stored.deviceId !== settings.deviceId) {
        new BrandNotice(BRAND, 'info', `Device ID “${stored.deviceId}” was replaced with ${settings.deviceId}.`);
      }
    }
  }

  /** Secrets go to the keychain, the rest to data.json. */
  async saveSettings(): Promise<void> {
    for (const key of SECRET_KEYS) {
      const id = secretId(key);
      if (this.app.secretStorage.getSecret(id) !== (this.settings[key] || null)) {
        this.app.secretStorage.setSecret(id, this.settings[key]);
      }
    }
    await this.saveData(withoutSecrets(this.settings));
  }
}
