const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { Library } = require('../lib/library');

// 三个压缩条目 10.png、2.png 和 .hidden/a.png，内容为便于断言的短文本。
const zip = Buffer.from(
  'UEsDBBQAAAAIAKEJnl0jyjkeBQAAAAMAAAAGAAAAMTAucG5nK0nNAwBQSwMEFAAAAAgAoQmeXWaKyhEFAAAAAwAAAAUAAAAyLnBuZyspzwcAUEsDBBQAAAAIAKEJnl0ry5mkBgAAAAQAAAANAAAALmhpZGRlbi9hLnBuZ8vITEkFAFBLAQIUABQAAAAIAKEJnl0jyjkeBQAAAAMAAAAGAAAAAAAAAAAAAACAAQAAAAAxMC5wbmdQSwECFAAUAAAACAChCZ5dZorKEQUAAAADAAAABQAAAAAAAAAAAAAAgAEpAAAAMi5wbmdQSwECFAAUAAAACAChCZ5dK8uZpAYAAAAEAAAADQAAAAAAAAAAAAAAgAFRAAAALmhpZGRlbi9hLnBuZ1BLBQYAAAAAAwADAKIAAACCAAAAAAA=',
  'base64'
);

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'offline-comics-'));
  const root = path.join(dir, '漫画');
  const data = path.join(dir, 'data');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, '10.jpg'), 'ten');
  fs.writeFileSync(path.join(root, '2.jpg'), 'two');
  const lib = new Library(data);
  lib.init();
  t.after(() => {
    lib.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  return { root, data, lib };
}

test('立即退出仍能续读，清空进度后保留书签和分组', async (t) => {
  const { root, lib, data } = fixture(t);
  const group = lib.createFolder('分组');
  await lib.addPaths([root], group.id);
  const { id } = lib.snapshot().books[0];
  lib.updateBook(id, { title: '别名', tags: ['A', 'A'] });
  const progress = lib.setProgress(id, 1, 2);
  lib.toggleBookmark(id, 1);
  lib.close();
  const next = new Library(data);
  next.init();
  assert.deepEqual(next.snapshot().progress[id], progress);
  assert.equal(next.bookById(id).lastReadAt, progress.updatedAt);
  assert.deepEqual(next.snapshot().recent, [id]);
  assert.equal(next.bookById(id).folderId, group.id);
  assert.deepEqual(next.bookById(id).tags, ['A']);
  assert.equal(next.bookById(id).title, '别名');
  next.clearAllProgress();
  next.close();
  lib.init();
  assert.equal(lib.bookById(id).lastReadAt, 0);
  assert.deepEqual(lib.snapshot().progress, {});
  assert.equal(lib.snapshot().bookmarks[0].page, 1);
});

test('重扫保留离线根目录，恢复后仍会清理确实消失的子目录', async (t) => {
  const { root, lib } = fixture(t);
  const child = path.join(root, 'child');
  fs.mkdirSync(child);
  fs.writeFileSync(path.join(child, '1.jpg'), 'one');
  assert.equal((await lib.addPaths([root, root])).added, 2);
  const book = lib.snapshot().books.find((item) => item.path === root);
  assert.equal((await lib.getPageData(book.id, 0)).data.toString(), 'two');
  lib.updateBook(book.id, { title: '保留名称' });
  fs.renameSync(root, root + '-offline');
  assert.deepEqual(await lib.refresh(), { added: 0, removed: 0, skipped: 1 });
  assert.equal(lib.snapshot().books.length, 2);
  fs.renameSync(root + '-offline', root);
  fs.unlinkSync(path.join(child, '1.jpg'));
  fs.writeFileSync(path.join(root, '1.jpg'), 'new');
  assert.equal((await lib.refresh()).removed, 1);
  assert.equal(lib.bookById(book.id).title, '保留名称');
  assert.equal((await lib.getPageData(book.id, 0)).data.toString(), 'new');
});

test('旧版曾在磁盘离线时清除单独导入的路径，重扫仍保留书目和自定义信息', async (t) => {
  const { root, lib } = fixture(t);
  const file = path.join(root, 'old.cbz');
  fs.writeFileSync(file, zip);
  await lib.addPaths([file]);
  const { id } = lib.snapshot().books[0];
  lib.updateBook(id, { title: '旧书名', tags: ['旧标签'] });
  lib.close();
  const saved = JSON.parse(fs.readFileSync(lib.libraryFile));
  saved.files = [];
  fs.writeFileSync(lib.libraryFile, JSON.stringify(saved));
  lib.init();
  assert.equal((await lib.refresh()).removed, 0);
  assert.equal(lib.bookById(id).title, '旧书名');
  assert.deepEqual(lib.bookById(id).tags, ['旧标签']);
});

test('主动移除不会删原件、连带移除子书或在重扫时自动加回', async (t) => {
  const { root, lib } = fixture(t);
  fs.writeFileSync(path.join(root, 'child.cbz'), zip);
  await lib.addPaths([root]);
  const { id } = lib.snapshot().books.find((book) => book.type === 'folder');
  lib.setProgress(id, 0, 2);
  lib.toggleBookmark(id, 0);
  lib.removeBook(id);
  await lib.refresh();
  assert.equal(lib.snapshot().books.length, 1);
  assert.equal(lib.bookById(id), null);
  assert.equal(lib.snapshot().bookmarks.length, 0);
  assert.equal(lib.snapshot().progress[id], undefined);
  assert.equal(fs.readFileSync(path.join(root, '2.jpg'), 'utf8'), 'two');
  await lib.addPaths([root]);
  assert.ok(lib.bookById(id));
});

test('压缩包并发读取复用句柄，重扫后释放，替换或暂时断开可以恢复', async (t) => {
  const { root, lib } = fixture(t);
  const file = path.join(root, '一本.cbz');
  fs.writeFileSync(file, zip);
  const [a, b] = await Promise.all([lib.getSession(file), lib.getSession(file)]);
  assert.equal(a, b);
  assert.deepEqual(a.pageNames(), ['2.png', '10.png']);
  const reading = Promise.all([a.read(0), b.read(1)]);
  await lib.addPaths([file]);
  assert.deepEqual((await reading).map(String), ['two', 'ten']);
  assert.ok(a.closed);
  const { id } = lib.snapshot().books[0];
  fs.renameSync(file, file + '.old');
  assert.equal((await lib.refresh()).skipped, 1);
  assert.ok(lib.bookById(id));
  fs.writeFileSync(file, Buffer.from(zip.toString('latin1').replaceAll('10.png', '10.txt'), 'latin1'));
  await lib.refresh();
  assert.equal(lib.bookById(id).pageCount, 1);
  assert.equal((await lib.getPages(id)).total, 1);
  const session = await lib.getSession(file);
  lib.removeBook(id);
  await Promise.resolve();
  assert.ok(session.closed);
  assert.ok(fs.existsSync(file));
});

test('损坏的压缩包和不支持的输入计入跳过项，失败后可重试', async (t) => {
  const { root, lib } = fixture(t);
  const file = path.join(root, 'broken.zip');
  fs.writeFileSync(file, 'bad');
  assert.equal((await lib.addPaths([file, 'relative.zip'])).skipped, 2);
  assert.equal(lib.snapshot().books.length, 0);
  fs.writeFileSync(file, zip);
  assert.equal((await lib.addPaths([file])).added, 1);
});

test('损坏的本地数据不被默认值覆盖', (t) => {
  const { data } = fixture(t);
  for (const [name, contents] of [
    ['library.json', '{"books":'],
    ['library.json', '{"books":[{"id":"../invalid"}]}'],
    ['state.json', '{"progress":[]}'],
    ['settings.json', 'null']
  ]) {
    const file = path.join(data, name);
    fs.writeFileSync(file, contents);
    assert.throws(() => new Library(data).init(), /无法读取/);
    assert.equal(fs.readFileSync(file, 'utf8'), contents);
    fs.unlinkSync(file);
  }
});

test('写入失败保留原数据，写入恢复后可以重试', async (t) => {
  const { root, lib } = fixture(t);
  await lib.addPaths([root]);
  const { id } = lib.snapshot().books[0];
  fs.mkdirSync(lib.libraryFile + '.tmp');
  assert.throws(() => lib.updateBook(id, { title: '保存失败' }));
  fs.rmdirSync(lib.libraryFile + '.tmp');
  assert.equal(lib.bookById(id).title, '漫画');
  lib.setProgress(id, 0, 2);
  lib.flushState();
  fs.mkdirSync(lib.stateFile + '.tmp');
  lib.setProgress(id, 1, 2);
  assert.throws(() => lib.flushState());
  assert.equal(JSON.parse(fs.readFileSync(lib.stateFile)).progress[id].page, 0);
  fs.rmdirSync(lib.stateFile + '.tmp');
  lib.close();
  assert.equal(JSON.parse(fs.readFileSync(lib.stateFile)).progress[id].page, 1);
});

test('并发重扫不会重复导入，预加载期间淘汰的压缩包仍能读取', async (t) => {
  const { root, lib } = fixture(t);
  const files = Array.from({ length: 4 }, (_, i) => path.join(root, i + '.zip'));
  for (const file of files) fs.writeFileSync(file, zip);
  const adding = lib.addPaths(files);
  await assert.rejects(lib.refresh(), /正在扫描/);
  assert.equal((await adding).added, 4);
  lib.clearPageCache();
  const pages = await Promise.all(lib.snapshot().books.map((book) => lib.getPageData(book.id, 1)));
  assert.deepEqual(pages.map(({ data }) => data.toString()), ['ten', 'ten', 'ten', 'ten']);
  assert.equal(lib.sessions.size, 3);
});

test('设置只接受合法字段及值，拒绝无效书签和越界页码', async (t) => {
  const { root, lib } = fixture(t);
  assert.equal(lib.settings.autoCheckUpdates, true);
  lib.updateSettings({ autoCheckUpdates: false });
  lib.init();
  assert.equal(lib.updateSettings({ autoCheckUpdates: 'true' }).autoCheckUpdates, false);
  const s = lib.updateSettings({ theme: 'light', brightness: 999, preloadPages: -1, unknown: true });
  assert.equal(s.brightness, 160);
  assert.equal(s.preloadPages, 0);
  assert.equal(s.unknown, undefined);
  assert.equal(lib.updateSettings({ theme: 'invalid' }).theme, 'light');
  assert.throws(() => lib.toggleBookmark('missing', 0));
  assert.equal(lib.getCoverPath('../outside'), null);
  await lib.addPaths([root]);
  const { id } = lib.snapshot().books[0];
  await assert.rejects(lib.getPageData(id, 0.5), /页码无效/);
  await assert.rejects(lib.getPageData(id, 2), /页面不存在/);
});
