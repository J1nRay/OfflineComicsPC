const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

if (!process.versions.electron) {
  const test = require('node:test');
  const { execFileSync } = require('node:child_process');
  const { Library } = require('../lib/library');

  test('Electron 双页恢复、卷轴释放、快速关窗保存进度和书签', async (t) => {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-reader-'));
    t.after(() => fs.rmSync(data, { recursive: true, force: true, maxRetries: 5 }));
    const root = path.join(data, 'book');
    fs.mkdirSync(root);
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    for (let i = 1; i <= 4; i++) fs.writeFileSync(path.join(root, i + '.png'), png);
    const lib = new Library(data);
    lib.init();
    await lib.addPaths([root]);
    lib.updateSettings({ doublePage: true, animation: false, autoCheckUpdates: false });
    const { id } = lib.snapshot().books[0];
    lib.close();

    execFileSync(require('electron'), [__filename], {
      env: { ...process.env, OC_DATA_DIR: data }, timeout: 20000, windowsHide: true
    });
    lib.init();
    assert.equal(lib.snapshot().progress[id]?.page, 2);
    assert.equal(lib.snapshot().progress[id].finished, true);
    assert.equal(lib.snapshot().progress[id].percent, 100);
    assert.equal(lib.snapshot().bookmarks[0]?.page, 2);
  });
} else {
  const data = process.env.OC_DATA_DIR;
  assert.ok(data && path.dirname(data) === os.tmpdir() && path.basename(data).startsWith('oc-reader-'),
    '请通过 npm test 启动，阅读器测试只使用临时书库');
  const { app } = require('electron');
  app.once('browser-window-created', (_event, win) => {
    win.webContents.once('did-finish-load', async () => {
      try {
        const result = await win.webContents.executeJavaScript(`(async () => {
          const wait = () => new Promise(resolve => setTimeout(resolve, 20));
          while (!document.querySelector('.book-card')) await wait();
          document.querySelector('.book-card').click();
          while (reader.hidden) await wait();
          await imgB.decode();
          await new Promise(requestAnimationFrame);
          pageInput.value = '4';
          pageInput.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter'}));
          const single = slotB.hidden;
          pageInput.value = '1';
          pageInput.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter'}));
          await imgB.decode();
          const restored = !slotB.hidden && imgB.naturalWidth > 0;
          document.querySelector('[data-mode="scroll"]').click();
          const count = scrollViewport.childElementCount;
          document.querySelector('[data-mode="flip"]').click();
          await imgA.decode();
          await new Promise(requestAnimationFrame);
          btnNext.click();
          btnNext.click();
          btnBookmark.click();
          return [single, restored, count, scrollViewport.childElementCount];
        })()`);
        assert.deepEqual(result, [true, true, 4, 0]);
        win.close();
      } catch (error) {
        console.error(error);
        app.exit(1);
      }
    });
  });
  require('../main');
}
