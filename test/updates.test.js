const test = require('node:test');
const assert = require('node:assert/strict');
const { checkForUpdates, releasePage } = require('../lib/updates');

const release = (tag_name, extra) => Response.json({ tag_name, draft: false, prerelease: false, ...extra });

test('更新只查询项目的公开正式版，按数字比较版本并忽略响应中的链接', async () => {
  const result = await checkForUpdates(async (url, options) => {
    assert.equal(url, 'https://api.github.com/repos/J1nRay/OfflineComicsPC/releases/latest');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
    return release('v1.10.0', { html_url: 'https://example.org/unknown' });
  }, '1.9.9');
  assert.equal(result, '1.10.0');
  assert.equal(releasePage, 'https://github.com/J1nRay/OfflineComicsPC/releases/latest');
  assert.equal(await checkForUpdates(() => release('2.0.0'), '1.10.0'), '2.0.0');
  assert.equal(await checkForUpdates(() => release('v1.10.0'), '1.10.0'), '');
  assert.equal(await checkForUpdates(() => release('v1.9.9'), '1.10.0'), '');
});

test('草稿、预发布、异常标签、限流及网络错误不能误报为新版或已是最新', async () => {
  for (const response of [
    release('v9.0.0', { draft: true }), release('v9.0.0', { prerelease: true }),
    release('v9.0.0-rc.1'), release('v9.0.0/other'), release(['v9.0.0']),
    Response.json({}), new Response('error'), new Response(null, { status: 403 })
  ]) {
    await assert.rejects(checkForUpdates(() => response, '1.1.0'));
  }
  await assert.rejects(checkForUpdates(async () => { throw new Error('offline'); }, '1.1.0'));
});
