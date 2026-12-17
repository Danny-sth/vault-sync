import { Notice, Plugin, TFile } from 'obsidian';
import { SyncManager } from './sync/SyncManager';
import { CipherSyncSettings, DEFAULT_SETTINGS } from './types';
import { resolveSettings } from './settings';
import { CipherSyncSettingTab } from './settingsTab';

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
      callback: () => void this.connect(),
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

  async connect(): Promise<void> {
    if (!this.settings.token) {
      new Notice('Cipher Sync: set the server token in the plugin settings.');
      return;
    }

    try {
      await this.syncManager?.connect();
    } catch (error) {
      console.error('[CipherSync] Connection failed:', error);
      new Notice('Cipher Sync: connection failed. See the developer console for details.');
    }
  }

  disconnect(): void {
    this.syncManager?.disconnect();
    this.updateStatusBar(false);
    new Notice('Cipher Sync: disconnected.');
  }

  private updateStatusBar(connected: boolean): void {
    if (!this.statusBarItem) return;
    this.statusBarItem.setText(connected ? '🟢 Sync' : '🔴 Sync');
    this.statusBarItem.setAttribute('aria-label', connected ? 'Cipher Sync: connected' : 'Cipher Sync: disconnected');
  }

  async loadSettings(): Promise<void> {
    const stored = (await this.loadData()) as Partial<CipherSyncSettings> | null;
    const { settings, save } = resolveSettings(stored);
    this.settings = settings;
    if (save) {
      await this.saveSettings();
      if (stored?.deviceId) {
        new Notice(`Cipher Sync: device ID "${stored.deviceId}" was replaced with ${settings.deviceId}.`);
      }
    }
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }
}
