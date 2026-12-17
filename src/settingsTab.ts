import { App, Modal, Notice, PluginSettingTab, Setting } from 'obsidian';
import type CipherSyncPlugin from './main';

const SALT_BYTES = 16;

export class CipherSyncSettingTab extends PluginSettingTab {
  constructor(app: App, private readonly plugin: CipherSyncPlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    const { settings } = this.plugin;
    containerEl.empty();

    new Setting(containerEl)
      .setName('Server URL')
      .setDesc('WebSocket address of your sync server.')
      .addText((text) =>
        text
          .setPlaceholder('wss://sync.example.com/ws')
          .setValue(settings.serverUrl)
          .onChange(async (value) => {
            settings.serverUrl = value.trim();
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName('Server token')
      .setDesc('Access token configured on your sync server.')
      .addText((text) => {
        text.inputEl.type = 'password';
        text
          .setValue(settings.token)
          .onChange(async (value) => {
            settings.token = value.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName('Device ID')
      .setDesc('Unique identifier of this device. Any value that is not a UUID is replaced with a new UUID on the next start.')
      .addText((text) =>
        text
          .setValue(settings.deviceId)
          .onChange(async (value) => {
            settings.deviceId = value.trim();
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName('Device name')
      .setDesc('Human-readable name of this device.')
      .addText((text) =>
        text
          .setPlaceholder('My laptop')
          .setValue(settings.deviceName)
          .onChange(async (value) => {
            settings.deviceName = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName('Connect on startup')
      .setDesc('Connect to the server when the app starts and reconnect when the connection drops.')
      .addToggle((toggle) =>
        toggle
          .setValue(settings.autoConnect)
          .onChange(async (value) => {
            settings.autoConnect = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName('Sync on connect')
      .setDesc('Catch up with the server every time the connection is established.')
      .addToggle((toggle) =>
        toggle
          .setValue(settings.syncOnStart)
          .onChange(async (value) => {
            settings.syncOnStart = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName('Upload delay')
      .setDesc('Milliseconds to wait after the last edit before a file is uploaded.')
      .addText((text) =>
        text
          .setValue(String(settings.debounceMs))
          .onChange(async (value) => {
            const delay = Number.parseInt(value, 10);
            if (Number.isNaN(delay) || delay < 0) return;
            settings.debounceMs = delay;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl).setName('End-to-end encryption').setHeading();

    new Setting(containerEl)
      .setName('Encrypt the vault')
      .setDesc('Encrypt file names and content on this device before upload. The server stores only ciphertext. Reconnect after changing.')
      .addToggle((toggle) =>
        toggle
          .setValue(settings.encryptionEnabled)
          .onChange(async (value) => {
            settings.encryptionEnabled = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName('Passphrase')
      .setDesc('Secret the vault key is derived from. Must be identical on every device. It never leaves the device.')
      .addText((text) => {
        text.inputEl.type = 'password';
        text
          .setValue(settings.encryptionPassphrase)
          .onChange(async (value) => {
            settings.encryptionPassphrase = value;
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName('Salt')
      .setDesc('Per-vault salt in Base64. Generate it once, then copy the same value to every device.')
      .addText((text) =>
        text
          .setValue(settings.encryptionSaltB64)
          .onChange(async (value) => {
            settings.encryptionSaltB64 = value.trim();
            await this.plugin.saveSettings();
          })
      )
      .addButton((button) =>
        button.setButtonText('Generate').onClick(() => {
          if (!settings.encryptionSaltB64) {
            void this.generateSalt();
            return;
          }
          // A new salt changes the derived key: nothing already on the server decrypts.
          new ConfirmModal(
            this.app,
            'Replace the salt?',
            'A salt is already set. A new salt changes the vault key, so the data already on the server can no longer be decrypted by any device.',
            'Replace',
            () => void this.generateSalt()
          ).open();
        })
      );

    new Setting(containerEl).setName('Actions').setHeading();

    new Setting(containerEl)
      .setName('Connection')
      .setDesc('Connect to or disconnect from the sync server.')
      .addButton((button) => button.setButtonText('Connect').onClick(() => void this.plugin.connect()))
      .addButton((button) => button.setButtonText('Disconnect').onClick(() => this.plugin.disconnect()));

    new Setting(containerEl)
      .setName('Full sync')
      .setDesc('Compare every file with the server instead of applying only recent changes.')
      .addButton((button) =>
        button.setButtonText('Sync now').onClick(() => void this.plugin.syncManager?.requestFullSync())
      );
  }

  private async generateSalt(): Promise<void> {
    const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
    this.plugin.settings.encryptionSaltB64 = btoa(String.fromCharCode(...salt));
    await this.plugin.saveSettings();
    this.display();
    new Notice('Cipher Sync: new salt generated. Copy it to your other devices.');
  }
}

/** Asks the user to confirm a destructive action. */
class ConfirmModal extends Modal {
  constructor(
    app: App,
    private readonly title: string,
    private readonly message: string,
    private readonly confirmText: string,
    private readonly onConfirm: () => void
  ) {
    super(app);
  }

  onOpen(): void {
    this.setTitle(this.title);
    this.contentEl.createEl('p', { text: this.message });
    new Setting(this.contentEl)
      .addButton((button) => button.setButtonText('Cancel').onClick(() => this.close()))
      .addButton((button) =>
        button
          .setButtonText(this.confirmText)
          .onClick(() => {
            this.close();
            this.onConfirm();
          })
      );
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
