import { App, Modal, PluginSettingTab, Setting, SettingDefinitionItem } from 'obsidian';
import type CipherSyncPlugin from './main';
import { CipherSyncSettings, DEFAULT_SETTINGS } from './types';
import { SyncFilter } from './sync/SyncFilter';
import { BRAND } from './ui/brand';
import { BrandNotice } from './ui/notice';

const SALT_BYTES = 16;

type SettingKey = keyof CipherSyncSettings;

/** Settings whose surrounding whitespace is never meaningful (pasted addresses, tokens, IDs). */
const TRIMMED_KEYS: ReadonlySet<string> = new Set<SettingKey>(['serverUrl', 'deviceId']);

export class CipherSyncSettingTab extends PluginSettingTab {
  constructor(app: App, private readonly plugin: CipherSyncPlugin) {
    super(app, plugin);
  }

  getSettingDefinitions(): SettingDefinitionItem<SettingKey>[] {
    return [
      {
        name: 'Server URL',
        desc: 'WebSocket address of your sync server.',
        aliases: ['address', 'host', 'websocket'],
        control: { type: 'text', key: 'serverUrl', placeholder: 'wss://sync.example.com/ws' },
      },
      {
        name: 'Server token',
        desc: 'Access token configured on your sync server.',
        aliases: ['password', 'auth'],
        render: (setting) => this.renderSecret(setting, 'token', true),
      },
      {
        name: 'Device ID',
        desc: 'Unique identifier of this device. Any value that is not a UUID is replaced with a new UUID on the next start.',
        control: { type: 'text', key: 'deviceId' },
      },
      {
        name: 'Device name',
        desc: 'Human-readable name of this device.',
        control: { type: 'text', key: 'deviceName', placeholder: 'My laptop' },
      },
      {
        name: 'Connect on startup',
        desc: 'Connect to the server when the app starts and reconnect when the connection drops.',
        control: { type: 'toggle', key: 'autoConnect' },
      },
      {
        name: 'Sync on connect',
        desc: 'Catch up with the server every time the connection is established.',
        control: { type: 'toggle', key: 'syncOnStart' },
      },
      {
        name: 'Sync plugin code',
        desc: 'Also sync the program code of community plugins. Off, each device installs its plugins from the directory and only their settings are synced. On, code changed on one device runs on all the others: turn it on only if you trust every device that holds the passphrase.',
        aliases: ['plugins', 'main.js'],
        control: { type: 'toggle', key: 'syncPluginCode' },
      },
      {
        name: 'Upload delay',
        desc: 'Milliseconds to wait after the last edit before a file is uploaded.',
        aliases: ['debounce'],
        control: {
          type: 'number',
          key: 'debounceMs',
          min: 0,
          step: 100,
          defaultValue: DEFAULT_SETTINGS.debounceMs,
          validate: (value) => (Number.isFinite(value) && value >= 0 ? undefined : 'Enter zero or a positive number.'),
        },
      },
      {
        type: 'group',
        heading: 'End-to-end encryption',
        items: [
          {
            name: 'Encrypt the vault',
            desc: 'Encrypt file names and content on this device before upload. The server stores only ciphertext. Reconnect after changing.',
            aliases: ['e2ee', 'encryption'],
            control: { type: 'toggle', key: 'encryptionEnabled' },
          },
          {
            name: 'Passphrase',
            desc: 'Secret the vault key is derived from. Must be identical on every device. It never leaves the device and is kept in the system keychain, not in the plugin folder.',
            aliases: ['password', 'key'],
            render: (setting) => this.renderSecret(setting, 'encryptionPassphrase', false),
          },
          {
            name: 'Salt',
            desc: 'Per-vault salt in Base64. Generate it once, then copy the same value to every device.',
            render: (setting) => this.renderSalt(setting),
          },
        ],
      },
      {
        type: 'group',
        heading: 'Actions',
        items: [
          {
            name: 'Connection',
            desc: 'Connect to or disconnect from the sync server.',
            render: (setting) => {
              setting
                .addButton((button) => button.setButtonText('Connect').onClick(() => void this.plugin.connect(true)))
                .addButton((button) => button.setButtonText('Disconnect').onClick(() => this.plugin.disconnect()));
            },
          },
          {
            name: 'Full sync',
            desc: 'Compare every file with the server instead of applying only recent changes.',
            render: (setting) => {
              setting.addButton((button) =>
                button.setButtonText('Sync now').onClick(() => void this.plugin.syncManager?.requestFullSync())
              );
            },
          },
        ],
      },
    ];
  }

  getControlValue(key: string): unknown {
    return (this.plugin.settings as unknown as Record<string, unknown>)[key];
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    if (key === 'encryptionEnabled' && value === false) {
      // Never by a slip of the finger: without encryption everything goes to the server readable.
      new ConfirmModal(
        this.app,
        'Turn encryption off?',
        'Without encryption the names and the content of your notes reach the server as plain text, readable by anyone with access to it. Notes encrypted earlier stop syncing on this device.',
        'Turn off',
        () => void this.store(key, false),
        () => this.update()
      ).open();
      return;
    }
    await this.store(key, value);
  }

  private async store(key: string, value: unknown): Promise<void> {
    const stored = typeof value === 'string' && TRIMMED_KEYS.has(key) ? value.trim() : value;
    (this.plugin.settings as unknown as Record<string, unknown>)[key] = stored;
    if (key === 'syncPluginCode') SyncFilter.setSyncCode(stored === true);
    await this.plugin.saveSettings();
  }

  /** A masked text field: the declarative text control has no password mode. */
  private renderSecret(setting: Setting, key: 'token' | 'encryptionPassphrase', trim: boolean): void {
    setting.addText((text) => {
      text.inputEl.type = 'password';
      text.setValue(this.plugin.settings[key]).onChange(async (value) => {
        this.plugin.settings[key] = trim ? value.trim() : value;
        await this.plugin.saveSettings();
      });
    });
  }

  private renderSalt(setting: Setting): void {
    const { settings } = this.plugin;
    setting
      .addText((text) =>
        text.setValue(settings.encryptionSaltB64).onChange(async (value) => {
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
  }

  private async generateSalt(): Promise<void> {
    const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
    this.plugin.settings.encryptionSaltB64 = btoa(String.fromCharCode(...salt));
    await this.plugin.saveSettings();
    this.update();
    new BrandNotice(BRAND, 'success', 'New salt generated. Copy it to your other devices.');
  }
}

/** Asks the user to confirm a destructive action. */
class ConfirmModal extends Modal {
  constructor(
    app: App,
    private readonly title: string,
    private readonly message: string,
    private readonly confirmText: string,
    private readonly onConfirm: () => void,
    private readonly onCancel: () => void = () => {}
  ) {
    super(app);
  }

  private confirmed = false;

  onOpen(): void {
    this.setTitle(this.title);
    this.contentEl.createEl('p', { text: this.message });
    new Setting(this.contentEl)
      .addButton((button) => button.setButtonText('Cancel').onClick(() => this.close()))
      .addButton((button) =>
        button
          .setButtonText(this.confirmText)
          .onClick(() => {
            this.confirmed = true;
            this.close();
            this.onConfirm();
          })
      );
  }

  onClose(): void {
    this.contentEl.empty();
    if (!this.confirmed) this.onCancel();
  }
}
