import { describe, it, expect, afterEach } from 'vitest';
import { SyncFilter } from './SyncFilter';

describe('код плагинов не синкается (17.12.2026)', () => {
  afterEach(() => SyncFilter.setSyncCode(false));

  it('по умолчанию скрипты в папке настроек не синкаются, настройки плагинов — да', () => {
    SyncFilter.setConfigDir('.obsidian');
    expect(SyncFilter.shouldSync('.obsidian/plugins/dataview/main.js')).toBe(false);
    expect(SyncFilter.shouldSync('.obsidian/plugins/x/lib/helper.MJS')).toBe(false);
    expect(SyncFilter.shouldSync('.obsidian/plugins/dataview/data.json')).toBe(true);
    expect(SyncFilter.shouldSync('.obsidian/snippets/my.css')).toBe(true);
  });

  it('выпуск плагина идёт одним куском: manifest и styles без main.js не синкаются (19.12.2026)', () => {
    SyncFilter.setConfigDir('.obsidian');
    expect(SyncFilter.shouldSync('.obsidian/plugins/icon-atlas/manifest.json')).toBe(false);
    expect(SyncFilter.shouldSync('.obsidian/plugins/icon-atlas/styles.css')).toBe(false);
    expect(SyncFilter.shouldSync('.obsidian/plugins/icon-atlas/data.json')).toBe(true);
    expect(SyncFilter.shouldSync('.obsidian/plugins/icon-atlas/assets/styles.css')).toBe(true);
    expect(SyncFilter.shouldSync('.obsidian/themes/Minimal/manifest.json')).toBe(true);
    SyncFilter.setSyncCode(true);
    expect(SyncFilter.shouldSync('.obsidian/plugins/icon-atlas/manifest.json')).toBe(true);
  });

  it('скрипты в самом волте — обычные файлы', () => {
    expect(SyncFilter.shouldSync('Code/script.js')).toBe(true);
  });

  it('с включённой настройкой код синкается', () => {
    SyncFilter.setSyncCode(true);
    expect(SyncFilter.shouldSync('.obsidian/plugins/dataview/main.js')).toBe(true);
  });
});
