const repo = 'J1nRay/OfflineComicsPC';
const releasePage = `https://github.com/${repo}/releases/latest`;
const stableTag = /^v?((?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2})$/;

async function checkForUpdates(request, currentVersion) {
  const response = await request(`https://api.github.com/repos/${repo}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'OfflineComics' },
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw new Error(`GitHub HTTP ${response.status}`);
  const release = await response.json();
  const version = typeof release?.tag_name === 'string' && stableTag.exec(release.tag_name)?.[1];
  if (!version || release.draft !== false || release.prerelease !== false) {
    throw new Error('无效的正式版信息');
  }
  return version.localeCompare(currentVersion, 'en', { numeric: true }) > 0 ? version : '';
}

module.exports = { checkForUpdates, releasePage };
