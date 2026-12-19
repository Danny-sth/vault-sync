import { describe, it, expect, beforeEach } from 'vitest';
import { InMemoryServer, ServerFile } from './harness/InMemoryServer';
import { TestDevice, offlineDelete, offlineWrite } from './harness/TestDevice';
import { FileChange } from '../src/sync/FileWatcher';
import { SyncFilter } from '../src/sync/SyncFilter';

/**
 * Протокольные сценарии «два устройства + сервер» на НАСТОЯЩИХ классах плагина
 * (SyncManager / FileWatcher / FileOperationService / ConflictResolver / TombstoneLogic).
 * Каждый пойманный в проде баг обязан оставить здесь сценарий — это анти-регрессия
 * для класса ошибок «синк потерял/воскресил файл».
 */

let server: InMemoryServer;

beforeEach(() => {
  server = new InMemoryServer();
});

async function bootDevice(id: string): Promise<TestDevice> {
  const d = new TestDevice(server, id);
  await d.start();
  await d.connectAndSync();
  return d;
}

describe('базовый обмен', () => {
  it('создание файла на A доезжает до B (live-broadcast)', async () => {
    const a = await bootDevice('A');
    const b = await bootDevice('B');

    await a.writeLocal('notes.md', 'hello');
    await a.scan();
    await b.flushDebounce();

    expect(server.livePaths()).toEqual(['notes.md']);
    expect(await b.readLocal('notes.md')).toBe('hello');
    a.stop(); b.stop();
  });

  it('live-удаление на A удаляет файл на B', async () => {
    const a = await bootDevice('A');
    await a.writeLocal('gone.md', 'x');
    await a.scan();

    const b = await bootDevice('B');
    expect(await b.readLocal('gone.md')).toBe('x');

    await a.deleteLocal('gone.md');
    await a.scan();
    await b.flushDebounce();

    expect(server.livePaths()).toEqual([]);
    expect(await b.readLocal('gone.md')).toBeNull();
    a.stop(); b.stop();
  });
});

describe('офлайн-удаления (баг 2026-07-08: чистка duq-доков не синканулась)', () => {
  it('файлы, удалённые при закрытом Obsidian, удаляются на сервере и на другом устройстве', async () => {
    const a = await bootDevice('A');
    for (const p of ['a.md', 'b.md', 'c.md']) await a.writeLocal(p, `content of ${p}`);
    await a.scan();

    const b = await bootDevice('B');
    expect(b.localPaths()).toEqual(['a.md', 'b.md', 'c.md']);

    await a.connectAndSync(); // A уже видел состояние сервера (lastSeq > 0), как любое работающее устройство

    // Obsidian закрыт → правки мимо плагина.
    a.stop();
    offlineDelete(a.fs, 'a.md');
    offlineDelete(a.fs, 'b.md');

    const a2 = new TestDevice(server, 'A', a.fs, a.local);
    await a2.start();
    await a2.connectAndSync();
    await b.flushDebounce();

    expect(server.livePaths()).toEqual(['c.md']);
    expect(server.tombstones.has('a.md')).toBe(true);
    expect(server.tombstones.has('b.md')).toBe(true);
    expect(b.localPaths()).toEqual(['c.md']);
    a2.stop(); b.stop();
  });

  it('переезд файла при закрытом Obsidian = создание нового + удаление старого', async () => {
    const a = await bootDevice('A');
    await a.writeLocal('docs/Note.md', 'важное');
    await a.scan();

    const b = await bootDevice('B');
    expect(await b.readLocal('docs/Note.md')).toBe('важное');

    await a.connectAndSync(); // A уже видел состояние сервера (lastSeq > 0)
    a.stop();
    offlineDelete(a.fs, 'docs/Note.md');
    offlineWrite(a.fs, 'docs/archive/Note.md', 'важное');

    const a2 = new TestDevice(server, 'A', a.fs, a.local);
    await a2.start();
    await a2.emitVaultLoadCreates(); // Obsidian на старте эмитит create для всех файлов
    await a2.connectAndSync();
    await b.flushDebounce();

    expect(server.livePaths()).toEqual(['docs/archive/Note.md']);
    expect(await b.readLocal('docs/archive/Note.md')).toBe('важное');
    expect(await b.readLocal('docs/Note.md')).toBeNull();
    a2.stop(); b.stop();
  });

  it('удаление НЕ выводится из отсутствия, если сервер менял файл после нашего lastSeq', async () => {
    const a = await bootDevice('A');
    await a.writeLocal('shared.md', 'v1');
    await a.scan();

    const b = await bootDevice('B');
    a.stop();

    // A удаляет офлайн, но B тем временем ОБНОВЛЯЕТ файл (seq уходит вперёд).
    offlineDelete(a.fs, 'shared.md');
    await b.writeLocal('shared.md', 'v2 от B');
    await b.scan();

    const a2 = new TestDevice(server, 'A', a.fs, a.local);
    await a2.start();
    await a2.connectAndSync();

    // Файл в дельте → офлайн-инференс обязан промолчать; свежая версия скачивается обратно.
    expect(server.livePaths()).toEqual(['shared.md']);
    expect(await a2.readLocal('shared.md')).toBe('v2 от B');
    a2.stop(); b.stop();
  });

  it('клапан: пустая/сломанная локальная ФС не превращается в массовое удаление на сервере', async () => {
    const a = await bootDevice('A');
    const many = Array.from({ length: 30 }, (_, i) => `n/${i}.md`);
    for (const p of many) await a.writeLocal(p, p);
    await a.scan();
    expect(server.livePaths().length).toBe(30);

    a.stop();
    for (const p of many) offlineDelete(a.fs, p); // «сдохла ФС» — всё исчезло

    const a2 = new TestDevice(server, 'A', a.fs, a.local);
    await a2.start();
    await a2.connectAndSync();

    expect(server.livePaths().length).toBe(30); // сервер не тронут
    expect(server.tombstones.size).toBe(0);
    a2.stop();
  });
});

describe('ложные delete от лага индекса (баг 2026-07-08: телефон удалял и воскрешал скачанное)', () => {
  it('файл, выпавший из листингов из-за гонки индексации, НЕ удаляется на сервере', async () => {
    const seeder = await bootDevice('S');
    await seeder.writeLocal('Coding/duq/archive/Agent-Prompts.md', 'prompts');
    await seeder.scan();
    seeder.stop();

    const phone = new TestDevice(server, 'phone');
    phone.app.indexLag = true; // мобильный Obsidian индексирует с задержкой
    await phone.start();
    await phone.connectAndSync(); // скачивает файл; markProcessed кладёт его в adapter-бакет

    // Гонка из прода: индекс догоняет ПОСЛЕ построения currentFiles, но ДО
    // снапшота listAllHiddenFilesInVault — файл выпадает из обоих листингов скана.
    const origList = phone.app.vault.adapter.list.bind(phone.app.vault.adapter);
    let indexed = false;
    phone.app.vault.adapter.list = async (dir: string) => {
      if (!indexed) { indexed = true; phone.app.indexNow(); }
      return origList(dir);
    };

    const emitted: FileChange[] = [];
    const fw = (phone.sm as any).fileWatcher;
    const forward = fw.onChangesDetected!;
    fw.onChangesDetected = (changes: FileChange[]) => { emitted.push(...changes); forward(changes); };

    await phone.scan();
    await phone.scan(); // и следующий тик тоже чист

    expect(emitted.filter(c => c.type === 'delete').map(c => c.path)).toEqual([]);
    expect(server.livePaths()).toContain('Coding/duq/archive/Agent-Prompts.md');
    expect(server.tombstones.size).toBe(0);
    phone.stop();
  });

  it('контроль: реально удалённый файл всё ещё удаляется', async () => {
    const a = await bootDevice('A');
    await a.writeLocal('real-delete.md', 'x');
    await a.scan();

    await a.deleteLocal('real-delete.md');
    await a.scan();

    expect(server.tombstones.has('real-delete.md')).toBe(true);
    a.stop();
  });
});

describe('stale-устройство и tombstone-floor', () => {
  it('устройство ниже floor получает fullState и НЕ пушит удаления из отсутствия', async () => {
    const a = await bootDevice('A');
    await a.writeLocal('f1.md', 'один');
    await a.writeLocal('f2.md', 'два');
    await a.scan();

    const b = await bootDevice('B');
    a.stop(); // A надолго офлайн

    await b.deleteLocal('f2.md');
    await b.scan();
    server.pruneAllTombstones(); // TTL вычистил tombstone — floor поднялся выше lastSeq A

    const a2 = new TestDevice(server, 'A', a.fs, a.local);
    await a2.start();
    await a2.connectAndSync(); // fullState

    // Сервер как источник правды: f2 удалён и локально, f1 жив; на сервер ничего не пушилось.
    expect(server.livePaths()).toEqual(['f1.md']);
    expect(await a2.readLocal('f2.md')).toBeNull();
    expect(await a2.readLocal('f1.md')).toBe('один');
    a2.stop(); b.stop();
  });
});

describe('корзина (.trash) — device-local, не синкается', () => {
  it('файл в .trash не уезжает на сервер, «удаление в корзину» синкает только удаление', async () => {
    const a = await bootDevice('A');
    await a.writeLocal('note.md', 'текст');
    await a.scan();
    expect(server.livePaths()).toEqual(['note.md']);

    // Пользователь удаляет заметку «в корзину»: Obsidian = delete оригинала + копия в .trash
    await a.deleteLocal('note.md');
    await a.writeLocal('.trash/note.md', 'текст');
    await a.scan();

    expect(server.livePaths()).toEqual([]); // удаление синкнулось
    expect(server.tombstones.has('note.md')).toBe(true);
    expect(server.livePaths().some(p => p.startsWith('.trash/'))).toBe(false); // корзина — нет
    a.stop();
  });
});

describe('конфликты и resurrection', () => {
  it('удаление на B при несинкнутой правке на A сохраняет conflict-копию', async () => {
    const a = await bootDevice('A');
    await a.writeLocal('draft.md', 'база');
    await a.scan();
    const b = await bootDevice('B');

    a.stomp.disconnect(); // A офлайн
    await a.writeLocal('draft.md', 'правка A без синка');
    await a.scan(); // уйдёт в pending

    await b.deleteLocal('draft.md');
    await b.scan();

    await a.connectAndSync(); // дельта приносит tombstone

    expect(await a.readLocal('draft.md')).toBeNull();
    const conflictCopy = a.localPaths().find(p => p.includes('(conflict'));
    expect(conflictCopy).toBeDefined();
    expect(await a.readLocal(conflictCopy!)).toBe('правка A без синка');
    a.stop(); b.stop();
  });

  it('конкурентная правка: A принимает серверную версию и сохраняет свою как конфликт', async () => {
    const a = await bootDevice('A');
    await a.writeLocal('note.md', 'база');
    await a.scan();
    const b = await bootDevice('B');

    a.stomp.disconnect();
    await a.writeLocal('note.md', 'версия A');
    await a.scan(); // pending upload

    await b.writeLocal('note.md', 'версия B');
    await b.scan(); // сервер уходит вперёд

    await a.connectAndSync();

    expect(await a.readLocal('note.md')).toBe('версия B');
    const conflictCopy = a.localPaths().find(p => p.includes('(conflict'));
    expect(conflictCopy).toBeDefined();
    expect(await a.readLocal(conflictCopy!)).toBe('версия A');
    // Сервер не затёрт stale-версией
    expect(server.files.get('note.md')).toBeDefined();
    a.stop(); b.stop();
  });

  it('re-create после увиденного удаления = подлинное воскрешение (baseSeq >= tomb.seq)', async () => {
    const a = await bootDevice('A');
    await a.writeLocal('phoenix.md', 'v1');
    await a.scan();
    const b = await bootDevice('B');

    await b.deleteLocal('phoenix.md');
    await b.scan();
    await a.flushDebounce(); // A видит tombstone (запоминает его seq)
    expect(await a.readLocal('phoenix.md')).toBeNull();

    await a.writeLocal('phoenix.md', 'v2 заново');
    await a.scan();
    await b.flushDebounce();

    expect(server.livePaths()).toEqual(['phoenix.md']);
    expect(server.tombstones.has('phoenix.md')).toBe(false); // tombstone снят
    expect(await b.readLocal('phoenix.md')).toBe('v2 заново');
    a.stop(); b.stop();
  });

  it('delete + re-create за офлайн: устройство не стирает пересозданный файл (tombstone старее live)', async () => {
    const a = await bootDevice('A');
    await a.writeLocal('reborn.md', 'v1');
    await a.scan();
    const b = await bootDevice('B');
    expect(await b.readLocal('reborn.md')).toBe('v1');

    b.stomp.disconnect(); // B офлайн пропускает и удаление, и пересоздание
    await a.deleteLocal('reborn.md');
    await a.scan();
    await a.writeLocal('reborn.md', 'v2 после пересоздания');
    await a.scan();

    await b.connectAndSync(); // дельта несёт И tombstone, И более новую live-запись

    expect(await b.readLocal('reborn.md')).toBe('v2 после пересоздания');
    expect(server.livePaths()).toEqual(['reborn.md']);
    a.stop(); b.stop();
  });

  it('stale re-push на затомбстоненный путь отклоняется и не воскрешает файл', async () => {
    const a = await bootDevice('A');
    await a.writeLocal('stale.md', 'v1');
    await a.scan();
    const b = await bootDevice('B');

    b.stomp.disconnect(); // B офлайн — не узнает про удаление
    await a.deleteLocal('stale.md');
    await a.scan();

    // B офлайн правит файл (queue) и, реконнектнувшись, пушит pending ДО дельты —
    // худший порядок: сервер обязан отбить (baseSeq < tomb.seq).
    await b.writeLocal('stale.md', 'правка B в пустоту');
    await b.scan();
    b.stomp.goOnline();
    await (b.sm as any).processPendingOperations();

    expect(server.livePaths()).toEqual([]); // файл НЕ воскрес
    // Правка B не потеряна — лежит conflict-копией.
    const conflictCopy = b.localPaths().find(p => p.includes('(conflict'));
    expect(conflictCopy).toBeDefined();
    expect(await b.readLocal(conflictCopy!)).toBe('правка B в пустоту');
    a.stop(); b.stop();
  });
});

describe('устаревшая выгрузка файла без базы (баг 2026-10-23: телефон затёр Daily-заметки Дака)', () => {
  // Файл создан на устройстве, пока оно было офлайн (шаблон Daily), а на сервере по этому
  // пути уже лежит более новая версия. У устройства нет базового хэша, и выгрузка уходит
  // раньше, чем догонялка скачает серверную версию (отложенная операция или вотчер).
  const paths = ['Daily/2026-10-22.md', 'note.md', 'deep/nested/dir/file.txt'];

  for (const path of paths) {
    for (const via of ['watcher', 'pending-queue'] as const) {
      it(`${via}: ${path} — серверная версия цела, локальная уходит в conflict-копию`, async () => {
        const phone = await bootDevice('phone');
        const duq = await bootDevice('duq');
        phone.stomp.disconnect(); // телефон офлайн
        await phone.writeLocal(path, 'шаблон телефона');

        await duq.writeLocal(path, 'записи Дака за день');
        await duq.scan();
        const serverHash = server.files.get(path)!.hash;

        if (via === 'watcher') {
          phone.stomp.goOnline(); // онлайн, но догонялка ещё не скачала дельту
          await phone.scan();
        } else {
          await phone.scan(); // офлайн → pending-операция
          phone.stomp.goOnline();
          await (phone.sm as any).processPendingOperations(); // очередь раньше дельты
        }

        expect(server.files.get(path)!.hash).toBe(serverHash);
        expect(new TextDecoder().decode(server.files.get(path)!.content)).toBe('записи Дака за день');

        await phone.connectAndSync();
        expect(await phone.readLocal(path)).toBe('записи Дака за день');
        const copy = phone.localPaths().find(p => p.includes('(conflict'));
        expect(copy).toBeDefined();
        expect(await phone.readLocal(copy!)).toBe('шаблон телефона');
        expect(new TextDecoder().decode(server.files.get(path)!.content)).toBe('записи Дака за день');
        phone.stop(); duq.stop();
      });
    }
  }
});

describe('конфликт выгрузки файла настроек', () => {
  // Файлы папки настроек пишет приложение, а не человек: conflict-копия там — мусор,
  // который разъезжается синком (2026-12-16: копии community-plugins.json на всех устройствах).
  it('принимается серверная версия, conflict-копия не создаётся', async () => {
    const path = '.obsidian/community-plugins.json';
    const phone = await bootDevice('phone');
    const desktop = await bootDevice('desktop');
    phone.stomp.disconnect();
    await phone.writeLocal(path, '["old-plugin"]');

    await desktop.writeLocal(path, '["new-plugin"]');
    await desktop.scan();

    phone.stomp.goOnline();
    await phone.scan();
    await phone.connectAndSync();

    expect(await phone.readLocal(path)).toBe('["new-plugin"]');
    expect(phone.localPaths().filter(p => p.includes('(conflict'))).toEqual([]);
    expect(new TextDecoder().decode(server.files.get(path)!.content)).toBe('["new-plugin"]');
    phone.stop(); desktop.stop();
  });
});

describe('сервер подменён или потерял базу (17.12.2026: пустой сервер унёс локальный волт в корзину)', () => {
  const NOTES = ['a.md', 'b.md', 'dir/c.md'];

  async function deviceWithNotes(): Promise<TestDevice> {
    const a = await bootDevice('A');
    for (const p of NOTES) await a.writeLocal(p, `content of ${p}`);
    await a.scan();
    expect(server.livePaths()).toEqual(NOTES);
    a.stop();
    return a;
  }

  it('пустой сервер с другой эпохой: локальные файлы остаются и выгружаются заново', async () => {
    const old = await deviceWithNotes();
    const fresh = new InMemoryServer();
    const a = new TestDevice(fresh, 'A', old.fs, old.local);
    await a.start();
    await a.connectAndSync();
    await a.connectAndSync(); // второй проход — именно он раньше приходил полным и удалял

    expect(a.localPaths()).toEqual(NOTES);
    expect(fresh.livePaths()).toEqual(NOTES);
    a.stop();
  });

  it('то же при ручном полном синке', async () => {
    const old = await deviceWithNotes();
    const fresh = new InMemoryServer();
    const a = new TestDevice(fresh, 'A', old.fs, old.local);
    await a.start();
    a.stomp.goOnline();
    await a.sm.requestFullSync();

    expect(a.localPaths()).toEqual(NOTES);
    expect(fresh.livePaths()).toEqual(NOTES);
    a.stop();
  });

  it('сервер без эпохи, у которого счётчик пошёл назад, — тоже другой сервер', async () => {
    server = new InMemoryServer(undefined);
    const old = await deviceWithNotes();
    const fresh = new InMemoryServer(undefined);
    const a = new TestDevice(fresh, 'A', old.fs, old.local);
    await a.start();
    await a.connectAndSync();
    await a.connectAndSync();

    expect(a.localPaths()).toEqual(NOTES);
    expect(fresh.livePaths()).toEqual(NOTES);
    a.stop();
  });

  it('на новом сервере другая версия файла: принимается серверная, своя остаётся копией', async () => {
    const old = await deviceWithNotes();
    const fresh = new InMemoryServer();
    const b = new TestDevice(fresh, 'B');
    await b.start();
    await b.connectAndSync();
    await b.writeLocal('a.md', 'other server, other text');
    await b.scan();

    const a = new TestDevice(fresh, 'A', old.fs, old.local);
    await a.start();
    await a.connectAndSync();

    expect(await a.readLocal('a.md')).toBe('other server, other text');
    const copies = a.localPaths().filter((p) => p.includes('conflict'));
    expect(copies).toHaveLength(1);
    expect(await a.readLocal(copies[0])).toBe('content of a.md');
    a.stop(); b.stop();
  });

  it('контроль: тот же сервер, файл удалён, tombstone вычищен — устаревшее устройство удаляет файл', async () => {
    const a = await bootDevice('A');
    const b = await bootDevice('B');
    await a.writeLocal('gone.md', 'x');
    await a.scan();
    await b.flushDebounce();
    b.stop();

    await a.deleteLocal('gone.md');
    await a.scan();
    server.pruneAllTombstones();

    const b2 = new TestDevice(server, 'B', b.fs, b.local);
    await b2.start();
    await b2.connectAndSync();
    expect(await b2.readLocal('gone.md')).toBeNull();
    a.stop(); b2.stop();
  });
});

describe('клапан массовых удалений (17.12.2026: сервер не может опустошить волт устройства)', () => {
  async function seed(a: TestDevice, count: number): Promise<string[]> {
    const paths = Array.from({ length: count }, (_, i) => `n${String(i).padStart(3, '0')}.md`);
    for (const p of paths) await a.writeLocal(p, `note ${p}`);
    await a.scan();
    await a.connectAndSync();
    return paths;
  }

  it('офлайн-устройство: сервер удалил всё — ничего не удаляется, пока пользователь не подтвердит', async () => {
    const a = await bootDevice('A');
    const paths = await seed(a, 30);
    a.stop();
    for (const p of paths) server.delete(p, 'attacker');

    const a2 = new TestDevice(server, 'A', a.fs, a.local);
    await a2.start();
    await a2.connectAndSync();
    await a2.connectAndSync();
    expect(a2.localPaths()).toEqual(paths);

    await a2.sm.requestFullSync(true);
    expect(a2.localPaths()).toEqual([]);
    a2.stop();
  });

  it('то же, когда tombstone-ы вычищены и сервер отдаёт пустое полное состояние', async () => {
    const a = await bootDevice('A');
    const paths = await seed(a, 30);
    a.stop();
    for (const p of paths) server.delete(p, 'attacker');
    server.pruneAllTombstones();

    const a2 = new TestDevice(server, 'A', a.fs, a.local);
    await a2.start();
    await a2.connectAndSync();
    await a2.sm.requestFullSync();
    expect(a2.localPaths()).toEqual(paths);
    a2.stop();
  });

  it('устройство на связи: поток удалений останавливается на пороге', async () => {
    const a = await bootDevice('A');
    const paths = await seed(a, 30);
    for (const p of paths) server.delete(p, 'attacker');
    await a.flushDebounce();

    expect(a.localPaths().length).toBe(10);
    a.stop();
  });

  it('контроль: удаление папки из 25 заметок в волте на 200 проходит', async () => {
    const a = await bootDevice('A');
    const paths = await seed(a, 200);
    a.stop();
    for (const p of paths.slice(0, 25)) server.delete(p, 'B');

    const a2 = new TestDevice(server, 'A', a.fs, a.local);
    await a2.start();
    await a2.connectAndSync();
    expect(a2.localPaths()).toEqual(paths.slice(25));
    a2.stop();
  });
});

describe('подписанные удаления (17.12.2026: удаление держателем ключа клапан не останавливает)', () => {
  const KEY = { passphrase: 'correct horse battery staple', saltB64: 'AAECAwQFBgcICQoLDA0ODw==' };

  async function bootEncrypted(id: string, from?: TestDevice): Promise<TestDevice> {
    const d = from ? new TestDevice(server, id, from.fs, from.local, KEY) : new TestDevice(server, id, undefined, undefined, KEY);
    await d.start();
    await d.connectAndSync();
    return d;
  }

  async function seed(a: TestDevice, count: number): Promise<string[]> {
    const paths = Array.from({ length: count }, (_, i) => `n${String(i).padStart(3, '0')}.md`);
    for (const p of paths) await a.writeLocal(p, `note ${p}`);
    await a.scan();
    await a.connectAndSync();
    return paths;
  }

  it('A удаляет 30 заметок — B (был офлайн) применяет без подтверждения', async () => {
    const a = await bootEncrypted('A');
    const paths = await seed(a, 30);
    const b = await bootEncrypted('B');
    expect(b.localPaths()).toEqual(paths);
    b.stop();

    for (const p of paths) await a.deleteLocal(p);
    await a.scan();
    expect(server.livePaths()).toEqual([]);
    expect([...server.tombstones.values()].every((t) => t.proof && t.hash)).toBe(true);

    const b2 = await bootEncrypted('B', b);
    expect(b2.localPaths()).toEqual([]);
    a.stop(); b2.stop();
  });

  it('то же вживую: поток подписанных удалений не упирается в порог', async () => {
    const a = await bootEncrypted('A');
    const paths = await seed(a, 30);
    const b = await bootEncrypted('B');
    for (const p of paths) await a.deleteLocal(p);
    await a.scan();
    await b.flushDebounce();

    expect(b.localPaths()).toEqual([]);
    a.stop(); b.stop();
  });

  it('удаление без подписи (сервер сам) по-прежнему останавливается', async () => {
    const a = await bootEncrypted('A');
    const paths = await seed(a, 30);
    a.stop();
    for (const p of [...server.files.keys()]) server.delete(p, 'filesystem');

    const a2 = await bootEncrypted('A', a);
    expect(a2.localPaths()).toEqual(paths);
    a2.stop();
  });

  it('чужая подпись (перенесённая с другого файла) не принимается', async () => {
    const a = await bootEncrypted('A');
    const paths = await seed(a, 30);
    const b = await bootEncrypted('B');
    b.stop();

    // A честно удаляет один файл; сервер подставляет его подпись ко всем остальным.
    await a.deleteLocal(paths[0]);
    await a.scan();
    const stolen = [...server.tombstones.values()][0];
    a.stop();
    for (const p of [...server.files.keys()]) server.delete(p, 'attacker', { proof: stolen.proof!, hash: stolen.hash! });

    const b2 = await bootEncrypted('B', b);
    expect(b2.localPaths()).toEqual(paths);
    b2.stop();
  });
});

describe('двойная загрузка (17.12.2026: телефон слал одно содержимое дважды)', () => {
  it('второе событие о файле, пришедшее пока первая загрузка в пути, не грузит его ещё раз', async () => {
    const a = await bootDevice('A');

    // Медленная сеть телефона: загрузка идёт дольше, чем дебаунс следующего события.
    const api = (a.sm as unknown as { apiClient: { upload(...args: unknown[]): Promise<number> } }).apiClient;
    const real = api.upload.bind(api);
    let uploads = 0;
    api.upload = async (...args: unknown[]) => {
      uploads++;
      await new Promise((r) => setTimeout(r, 20));
      return real(...args);
    };

    await a.writeLocal('note.md', 'once');
    a.sm.queueUploadByPath('note.md'); // событие создания → первая загрузка
    await new Promise((r) => setTimeout(r, 10));
    a.sm.queueUploadByPath('note.md'); // опрос диска замечает тот же файл
    await new Promise((r) => setTimeout(r, 80));

    expect(uploads).toBe(1);
    expect(server.livePaths()).toEqual(['note.md']);
    a.stop();
  });

  it('второе событие об удалении файла не шлёт удаление ещё раз', async () => {
    const a = await bootDevice('A');
    await a.writeLocal('note.md', 'once');
    await a.scan();

    const api = (a.sm as unknown as { apiClient: { delete(...args: unknown[]): Promise<number> } }).apiClient;
    const real = api.delete.bind(api);
    let deletes = 0;
    api.delete = async (...args: unknown[]) => {
      deletes++;
      await new Promise((r) => setTimeout(r, 20));
      return real(...args);
    };

    await a.deleteLocal('note.md');
    a.sm.queueFileDelete('note.md'); // событие удаления → первый запрос
    await new Promise((r) => setTimeout(r, 10));
    a.sm.queueFileDelete('note.md'); // опрос диска замечает ту же пропажу, запрос ещё в пути
    await new Promise((r) => setTimeout(r, 60));
    a.sm.queueFileDelete('note.md'); // и ещё раз, когда запрос уже завершён
    await new Promise((r) => setTimeout(r, 40));

    expect(deletes).toBe(1);
    expect(server.livePaths()).toEqual([]);
    a.stop();
  });

  it('удаление файла, загрузка которого ещё в пути, доходит до сервера', async () => {
    const a = await bootDevice('A');
    const api = (a.sm as unknown as { apiClient: { upload(...args: unknown[]): Promise<number> } }).apiClient;
    const real = api.upload.bind(api);
    api.upload = async (...args: unknown[]) => {
      await new Promise((r) => setTimeout(r, 30));
      return real(...args);
    };

    await a.writeLocal('note.md', 'short-lived');
    a.sm.queueUploadByPath('note.md');
    await new Promise((r) => setTimeout(r, 10));
    await a.deleteLocal('note.md');
    void (a.sm as unknown as { deleteFile(path: string): Promise<void> }).deleteFile('note.md');
    await new Promise((r) => setTimeout(r, 100));

    expect(server.livePaths()).toEqual([]);
    a.stop();
  });
});

describe('защита от отката (17.12.2026: сервер не может выдать старую версию за текущую)', () => {
  const KEY = { passphrase: 'correct horse battery staple', saltB64: 'c2FsdHNhbHRzYWx0c2FsdA==' };

  async function boot(id: string, from?: TestDevice): Promise<TestDevice> {
    const d = from ? new TestDevice(server, id, from.fs, from.local, KEY) : new TestDevice(server, id, undefined, undefined, KEY);
    await d.start();
    await d.connectAndSync();
    return d;
  }

  /** A пишет v1, затем v2; B получил обе. Возвращает серверную запись v1 — то, что подсунет сервер. */
  async function twoVersions(): Promise<{ a: TestDevice; b: TestDevice; path: string; old: ServerFile }> {
    const a = await boot('A');
    const b = await boot('B');
    await a.writeLocal('note.md', 'v1');
    await a.scan();
    const path = [...server.files.keys()][0];
    const old = { ...server.files.get(path)! };
    await a.writeLocal('note.md', 'v2');
    await a.scan();
    await b.flushDebounce();
    expect(await b.readLocal('note.md')).toBe('v2');
    return { a, b, path, old };
  }

  it('старая версия со своим настоящим штампом не принимается ни вживую, ни полным синком', async () => {
    const { b, path, old } = await twoVersions();

    server.plant(path, old);
    await b.flushDebounce();
    expect(await b.readLocal('note.md')).toBe('v2');

    await b.sm.requestFullSync();
    expect(await b.readLocal('note.md')).toBe('v2');
  });

  it('устройство, бывшее офлайн, тоже не берёт откат', async () => {
    const { b, path, old } = await twoVersions();
    b.stop();
    server.plant(path, old);

    const b2 = await boot('B', b);
    expect(await b2.readLocal('note.md')).toBe('v2');
  });

  it('содержимое без штампа по пути, у которого штамп уже был, не принимается; команда принимает', async () => {
    const { b, path, old } = await twoVersions();

    server.plant(path, { ...old, stamp: undefined });
    await b.flushDebounce();
    expect(await b.readLocal('note.md')).toBe('v2');

    await b.sm.requestFullSync(false, true);
    expect(await b.readLocal('note.md')).toBe('v1');
  });

  it('удалённый файл сервер не воскрешает старой версией', async () => {
    const { a, b, path, old } = await twoVersions();
    await a.deleteLocal('note.md');
    await a.scan();
    await b.flushDebounce();
    expect(b.localPaths()).toEqual([]);

    server.plant(path, old);
    await b.flushDebounce();
    expect(b.localPaths()).toEqual([]);
  });

  it('штамп, перенесённый с другой версии, не принимается', async () => {
    const { b, path, old } = await twoVersions();
    const current = server.files.get(path)!;

    server.plant(path, { ...old, stamp: { version: current.stamp!.version + 1, mac: current.stamp!.mac } });
    await b.flushDebounce();
    expect(await b.readLocal('note.md')).toBe('v2');
  });

  it('новая правка другого устройства принимается как обычно', async () => {
    const { a, b } = await twoVersions();
    await a.writeLocal('note.md', 'v3');
    await a.scan();
    await b.flushDebounce();
    expect(await b.readLocal('note.md')).toBe('v3');
  });

  it('содержимое, записанное до штампов, устройство штампует при первом синке', async () => {
    const a = await boot('A');
    await a.writeLocal('note.md', 'old world');
    await a.scan();
    const path = [...server.files.keys()][0];
    const unstamped = { ...server.files.get(path)!, stamp: undefined };
    a.stop();
    server.files.set(path, unstamped);

    const fresh = new TestDevice(server, 'A', a.fs, undefined, KEY); // обновлённый плагин: память пуста
    await fresh.start();
    await fresh.connectAndSync();

    expect(server.files.get(path)!.stamp).toBeDefined();
    server.plant(path, { ...unstamped, content: new Uint8Array([1, 2, 3]), hash: 'f'.repeat(64) });
    await fresh.flushDebounce();
    expect(await fresh.readLocal('note.md')).toBe('old world');
  });
});

describe('код плагинов выведен из синка (17.12.2026)', () => {
  it('ранее синкнутый main.js не удаляется ни с сервера, ни с устройства', async () => {
    const CODE = '.obsidian/plugins/dataview/main.js';
    try {
      const a = await bootDevice('A');
      SyncFilter.setSyncCode(true); // как у устройства с прежней версией: код синкался
      await a.writeLocal(CODE, 'module.exports = {}');
      await a.writeLocal('note.md', 'x');
      await a.scan();
      await a.connectAndSync();
      expect(server.livePaths()).toContain(CODE);
      a.stop();

      // Обновление плагина: SyncManager при старте выключает синк кода (настройка по умолчанию).
      const a2 = new TestDevice(server, 'A', a.fs, a.local);
      await a2.start();
      await a2.connectAndSync();
      await a2.sm.requestFullSync();
      await a2.scan();

      expect(server.livePaths()).toContain(CODE);
      expect(await a2.readLocal(CODE)).toBe('module.exports = {}');
      a2.stop();
    } finally {
      SyncFilter.setSyncCode(false);
    }
  });
});

describe('вотчер не сканирует до готовой базы (19.12.2026: десктоп после старта минуту перехэшировал весь волт)', () => {
  it('проход до готовой базы не сообщает о файлах; после — сообщает только о новых', async () => {
    const { FileWatcher } = await import('../src/sync/FileWatcher');
    const { FakeApp } = await import('./harness/FakeApp');
    const app = new FakeApp();
    for (let i = 0; i < 50; i++) await app.vault.adapter.write(`n${i}.md`, `${i}`);
    const w = new FileWatcher(app as any);
    const seen: string[] = [];
    w.onChangesDetected = (c) => seen.push(...c.map((x) => x.path));
    await w.forceScan();
    expect(seen).toEqual([]);
    await (w as any).buildBaseline();
    await app.vault.adapter.write('new.md', 'x');
    await w.forceScan();
    expect(seen).toEqual(['new.md']);
  });
});
