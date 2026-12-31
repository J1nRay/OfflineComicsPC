// 书库核心：扫描导入、封面、页码、阅读进度、书签与设置持久化
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { scanRoot } = require('./scanner');
const { ZipSession } = require('./archive');
const { makeCover, saveCover } = require('./cover');
const { naturalCompare, isImageFile } = require('./media');

const DEFAULT_SETTINGS = {
  autoCheckUpdates: true,
  theme: 'dark',
  readingMode: 'flip',
  direction: 'rtl',
  fitMode: 'height',
  doublePage: false,
  pageGap: 8,
  background: 'ink',
  autoHideToolbar: true,
  animation: true,
  preloadPages: 2,
  brightness: 100,
  showPageNumber: true,
  librarySort: 'recent',
  cardSize: 'md'
};

const MAX_OPEN_ARCHIVES = 3;

function pathKey(value) {
  return path.resolve(value).toLowerCase();
}

function isWithin(key, dir) {
  return key === dir || key.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
}

function readJson(file, fallback, validate = () => true) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data) || !validate(data)) {
      throw new Error('数据格式不正确');
    }
    return data;
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw new Error(`无法读取 ${file}，请检查权限或从备份恢复。\n${error.message}`);
  }
}

function writeJsonAtomic(file, data) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { flush: true });
  fs.renameSync(tmp, file);
}

const validId = (id) => typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id);
const absolutePath = (value) => typeof value === 'string' && path.isAbsolute(value);
const listOf = (items, check) => Array.isArray(items) && items.every(check);

function validLibrary(data) {
  return listOf(data.books, (book) => validId(book?.id) && absolutePath(book.path)
      && ['archive', 'folder'].includes(book.type) && typeof book.title === 'string'
      && Number.isSafeInteger(book.pageCount) && book.pageCount >= 0)
    && listOf(data.folders ?? [], (folder) => validId(folder?.id) && typeof folder.name === 'string')
    && [data.roots, data.files, data.ignored].every((paths) => listOf(paths ?? [], absolutePath));
}

function validState(data) {
  return data.progress && typeof data.progress === 'object' && !Array.isArray(data.progress)
    && Object.values(data.progress).every((item) => Number.isInteger(item?.page) && Number.isFinite(item.percent))
    && listOf(data.bookmarks ?? [], (mark) => validId(mark?.id) && validId(mark.bookId) && Number.isInteger(mark.page))
    && listOf(data.recent ?? [], validId);
}

function clamp(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

const SETTING_OPTIONS = {
  theme: ['dark', 'light', 'system'],
  readingMode: ['flip', 'scroll'],
  direction: ['rtl', 'ltr'],
  fitMode: ['height', 'page', 'width', 'original'],
  background: ['ink', 'graphite', 'sepia', 'white'],
  librarySort: ['recent', 'name', 'added', 'pages'],
  cardSize: ['sm', 'md', 'lg']
};

function normalizeSettings(input, current = DEFAULT_SETTINGS) {
  const next = { ...current };
  for (const [key, fallback] of Object.entries(DEFAULT_SETTINGS)) {
    const value = input[key];
    if (typeof value !== typeof fallback || (SETTING_OPTIONS[key] && !SETTING_OPTIONS[key].includes(value))) continue;
    next[key] = value;
  }
  next.pageGap = clamp(next.pageGap, 0, 48, current.pageGap);
  next.brightness = clamp(next.brightness, 40, 160, current.brightness);
  next.preloadPages = clamp(next.preloadPages, 0, 6, current.preloadPages);
  return next;
}

class Library {
  constructor(dataDir, onSaveError = console.error) {
    this.onSaveError = onSaveError;
    this.dataDir = dataDir;
    this.coverDir = path.join(dataDir, 'covers');
    this.libraryFile = path.join(dataDir, 'library.json');
    this.stateFile = path.join(dataDir, 'state.json');
    this.settingsFile = path.join(dataDir, 'settings.json');

    this.library = { folders: [], roots: [], files: [], books: [], ignored: [] };
    this.state = { progress: {}, bookmarks: [], recent: [] };
    this.settings = { ...DEFAULT_SETTINGS };

    this.sessions = new Map(); // 压缩包路径 -> ZipSession（LRU）
    this.folderPages = new Map(); // 书籍 id -> 文件夹内图片名（有序缓存）
    this.stateTimer = null;
  }

  init() {
    fs.mkdirSync(this.coverDir, { recursive: true });

    const state = readJson(this.stateFile, this.state, validState);
    this.state = {
      progress: state.progress,
      bookmarks: state.bookmarks ?? [],
      recent: state.recent ?? []
    };
    this.settings = normalizeSettings(readJson(this.settingsFile, {}));
    this.loadLibrary();
  }

  loadLibrary() {
    const library = readJson(this.libraryFile, { books: [] }, validLibrary);
    const folders = library.folders ?? [];
    const folderIds = new Set(folders.map((folder) => folder.id));
    this.library = {
      folders,
      roots: library.roots ?? [],
      files: library.files ?? [],
      books: library.books.map((book) => ({
        ...book,
        lastReadAt: this.state.progress[book.id]?.updatedAt || 0,
        hasCover: Boolean(book.hasCover && fs.existsSync(this.coverPath(book.id))),
        tags: Array.isArray(book.tags)
          ? book.tags.filter((tag) => typeof tag === 'string' && tag.trim()).slice(0, 20)
          : [],
        folderId: folderIds.has(book.folderId) ? book.folderId : null,
        coverPage: Number.isInteger(book.coverPage) ? book.coverPage : 0
      })),
      ignored: library.ignored ?? []
    };
  }

  saveLibrary() {
    try {
      writeJsonAtomic(this.libraryFile, this.library);
    } catch (error) {
      // 避免本次失败的编辑在下一次成功保存时一起提交。
      this.loadLibrary();
      throw error;
    }
  }

  scheduleStateSave() {
    this.stateDirty = true;
    if (this.stateTimer) return;
    this.stateTimer = setTimeout(() => {
      try {
        this.flushState();
      } catch (error) {
        this.onSaveError(error);
      }
    }, 250);
  }

  flushState() {
    clearTimeout(this.stateTimer);
    this.stateTimer = null;
    if (!this.stateDirty) return;
    writeJsonAtomic(this.stateFile, this.state);
    this.stateDirty = false;
  }

  close() {
    this.clearPageCache();
    this.flushState();
  }

  bookById(id) {
    return this.library.books.find((book) => book.id === id) || null;
  }

  snapshot() {
    return {
      books: this.library.books,
      roots: [...this.library.roots],
      folders: [...this.library.folders],
      progress: this.state.progress,
      bookmarks: this.state.bookmarks,
      recent: this.state.recent,
      settings: this.settings
    };
  }

  coverPath(id) {
    return path.join(this.coverDir, `${id}.jpg`);
  }

  getCoverPath(id) {
    if (!validId(id)) return null;
    const file = this.coverPath(id);
    return fs.existsSync(file) ? file : null;
  }

  // ---------------- 导入与刷新 ----------------

  addPaths(paths, folderId = null) {
    if (!Array.isArray(paths)) throw new Error('导入路径无效');
    const folder = this.library.folders.find((item) => item.id === folderId);
    return this.scan(paths, folder?.id ?? null, false);
  }

  refresh() {
    return this.scan([...this.library.roots, ...this.library.files], null, true);
  }

  async scan(paths, folderId, refresh) {
    if (this.scanning) throw new Error('正在扫描书库，请稍后再试');
    this.scanning = true;
    try {
      this.clearPageCache();
      const existing = new Map(this.library.books.map((book) => [pathKey(book.path), book]));
      const ignored = new Set(this.library.ignored.map(pathKey));
      const seen = new Set();
      const scannedRoots = [];
      const unavailable = [];
      let skipped = 0;
      let added = 0;
      const removed = [];

      for (const input of paths) {
        if (!absolutePath(input)) {
          skipped++;
          continue;
        }
        const result = await scanRoot(input);
        skipped += result.skipped.length + result.unavailable.length;
        unavailable.push(...result.unavailable.map(pathKey));
        if (refresh && result.directory) scannedRoots.push(pathKey(input));
        if (!refresh && result.directory && !result.unavailable.includes(input)
            && !this.library.roots.some((root) => pathKey(root) === pathKey(input))) {
          this.library.roots.push(input);
        }
        for (const descriptor of result.books) {
          const key = pathKey(descriptor.path);
          if (seen.has(key) || (refresh && ignored.has(key))) continue;
          seen.add(key);
          const book = await this.importDescriptor(descriptor, existing.get(key), folderId);
          if (!book) {
            skipped++;
            continue;
          }
          if (!existing.has(key)) added++;
          if (!refresh) {
            ignored.delete(key);
            if (!result.directory && !this.library.files.some((file) => pathKey(file) === key)) {
              this.library.files.push(input);
            }
          }
        }
      }

      if (refresh) {
        this.library.books = this.library.books.filter((book) => {
          const key = pathKey(book.path);
          // 只有成功扫描的目录才能证明书目已经从磁盘消失。
          if (seen.has(key) || unavailable.some((dir) => isWithin(key, dir))) return true;
          if (!scannedRoots.some((root) => isWithin(key, root))) return true;
          removed.push(book);
          return false;
        });
      } else {
        this.library.ignored = this.library.ignored.filter((item) => ignored.has(pathKey(item)));
      }
      this.saveLibrary();
      for (const book of removed) this.forgetBook(book);
      return { added, removed: removed.length, skipped };
    } finally {
      this.scanning = false;
    }
  }

  async importDescriptor(descriptor, existing, folderId) {
    let stat;
    try {
      stat = await fsp.stat(descriptor.path);
    } catch {
      return null;
    }

    const archive = descriptor.type === 'archive';
    const unchanged = existing && existing.type === descriptor.type
      && existing.mtimeMs === stat.mtimeMs && existing.sizeBytes === stat.size;
    const cachedCover = unchanged && existing.hasCover && (archive || existing.pageCount === descriptor.pages.length)
      && fs.existsSync(this.coverPath(existing.id));
    if (archive && cachedCover) return existing;

    let session;
    if (archive) {
      try {
        session = await this.getSession(descriptor.path);
      } catch (error) {
        console.warn('无法读取压缩包', descriptor.path, error.message);
        return null;
      }
    }
    const pageCount = archive ? session.pageCount : descriptor.pages.length;
    if (!pageCount) return null;

    const book = existing || {
      id: crypto.createHash('sha1').update(pathKey(descriptor.path)).digest('hex').slice(0, 16),
      path: descriptor.path,
      addedAt: Date.now(),
      lastReadAt: 0,
      folderId,
      tags: [],
      coverPage: 0
    };
    if (!existing) {
      if (this.bookById(book.id)) book.id = crypto.randomBytes(8).toString('hex');
      this.library.books.push(book);
    }
    book.type = descriptor.type;
    if (!book.customTitle) book.title = descriptor.title || path.basename(descriptor.path);
    book.pageCount = pageCount;
    book.sizeBytes = stat.size;
    book.mtimeMs = stat.mtimeMs;
    if (book.coverPage >= pageCount || book.coverPage < 0) book.coverPage = 0;
    if (!cachedCover) {
      let jpeg;
      if (archive) {
        try {
          jpeg = makeCover(await session.read(book.coverPage));
        } catch { /* 读取失败时使用页面预览 */ }
      } else {
        jpeg = makeCover(descriptor.pages[book.coverPage]);
      }
      book.hasCover = saveCover(this.coverDir, book.id, jpeg);
      book.coverUpdatedAt = Date.now();
    }
    return book;
  }

  forgetBook(book) {
    this.closeSession(pathKey(book.path));
    this.folderPages.delete(book.id);
    try {
      fs.rmSync(this.coverPath(book.id), { force: true });
    } catch { /* ignore */ }
  }

  removeBook(id) {
    if (this.scanning) throw new Error('正在扫描书库，请稍后再试');
    const book = this.bookById(id);
    if (!book) return false;
    const key = pathKey(book.path);
    this.library.books = this.library.books.filter((item) => item.id !== id);
    this.library.files = this.library.files.filter((file) => pathKey(file) !== key);
    if (book.type === 'folder' && !this.library.books.some((item) => isWithin(pathKey(item.path), key))) {
      this.library.roots = this.library.roots.filter((root) => pathKey(root) !== key);
    }
    if (!this.library.ignored.some((item) => pathKey(item) === key)) this.library.ignored.push(book.path);
    this.saveLibrary();
    this.forgetBook(book);
    this.state.bookmarks = this.state.bookmarks.filter((mark) => mark.bookId !== id);
    this.clearBookProgress(id);
    return true;
  }

  // ---------------- 文件夹与书籍信息 ----------------

  createFolder(name) {
    const clean = String(name || '').trim().slice(0, 40);
    if (!clean) return null;
    const folder = {
      id: `f${crypto.randomUUID().slice(0, 8)}`,
      name: clean,
      createdAt: Date.now()
    };
    this.library.folders.push(folder);
    this.saveLibrary();
    return folder;
  }

  renameFolder(id, name) {
    const folder = this.library.folders.find((item) => item.id === id);
    const clean = String(name || '').trim().slice(0, 40);
    if (!folder || !clean) return null;
    folder.name = clean;
    this.saveLibrary();
    return folder;
  }

  deleteFolder(id) {
    const folder = this.library.folders.find((item) => item.id === id);
    if (!folder) return false;
    this.library.folders = this.library.folders.filter((item) => item.id !== id);
    for (const book of this.library.books) {
      if (book.folderId === id) book.folderId = null;
    }
    this.saveLibrary();
    return true;
  }

  updateBook(id, patch) {
    const book = this.bookById(id);
    if (!book || !patch || typeof patch !== 'object') return null;

    if (typeof patch.title === 'string') {
      const title = patch.title.trim().slice(0, 120);
      if (title) {
        book.title = title;
        book.customTitle = true;
      }
    }
    if (Array.isArray(patch.tags)) {
      const tags = [];
      for (const raw of patch.tags) {
        const tag = String(raw || '').trim().slice(0, 24);
        if (tag && !tags.includes(tag)) tags.push(tag);
        if (tags.length >= 20) break;
      }
      book.tags = tags;
    }
    if ('folderId' in patch) {
      const folderId = patch.folderId;
      book.folderId = folderId && this.library.folders.some((folder) => folder.id === folderId)
        ? folderId
        : null;
    }

    this.saveLibrary();
    return book;
  }

  async setCoverPage(id, pageIndex) {
    const book = this.bookById(id);
    if (!book) return null;
    const index = clamp(pageIndex, 0, Math.max(0, book.pageCount - 1), 0);
    let jpeg = null;
    try {
      const { data } = await this.getPageData(id, index);
      jpeg = makeCover(data);
    } catch {
      return null;
    }
    if (!jpeg || !saveCover(this.coverDir, book.id, jpeg)) return null;
    book.coverPage = index;
    book.hasCover = true;
    book.coverUpdatedAt = Date.now();
    this.saveLibrary();
    return book;
  }

  // ---------------- 页面数据 ----------------

  closeSession(key) {
    const pending = this.sessions.get(key);
    if (!pending) return;
    this.sessions.delete(key);
    pending.then((session) => session.close(), () => {});
  }

  clearPageCache() {
    for (const key of this.sessions.keys()) this.closeSession(key);
    this.folderPages.clear();
  }

  getSession(filePath) {
    const key = pathKey(filePath);
    let pending = this.sessions.get(key);
    if (pending) {
      this.sessions.delete(key);
    } else {
      // 缓存正在打开的任务，避免同一书的并发预加载反复创建句柄。
      pending = ZipSession.open(filePath);
      pending.catch(() => {
        if (this.sessions.get(key) === pending) this.sessions.delete(key);
      });
    }
    this.sessions.set(key, pending);
    if (this.sessions.size > MAX_OPEN_ARCHIVES) this.closeSession(this.sessions.keys().next().value);
    return pending;
  }

  async folderPageNames(book) {
    const cached = this.folderPages.get(book.id);
    if (cached) return cached;
    const entries = await fsp.readdir(book.path, { withFileTypes: true });
    const names = entries
      .filter((entry) => entry.isFile() && isImageFile(entry.name))
      .map((entry) => entry.name)
      .sort(naturalCompare);
    this.folderPages.set(book.id, names);
    return names;
  }

  async getPages(id) {
    const book = this.bookById(id);
    if (!book) throw new Error('书籍不存在');

    if (book.type === 'folder') {
      const names = await this.folderPageNames(book);
      return {
        total: names.length,
        pages: names.map((name, index) => ({ index, name }))
      };
    }

    const session = await this.getSession(book.path);
    const pages = session.pageNames().map((name, index) => ({
      index,
      name: name.split('/').pop() || name
    }));
    return { total: pages.length, pages };
  }

  async getPageData(id, index) {
    const book = this.bookById(id);
    if (!book) throw new Error('书籍不存在');
    if (!Number.isInteger(index) || index < 0) throw new Error('页码无效');

    if (book.type === 'folder') {
      const names = await this.folderPageNames(book);
      const name = names[index];
      if (!name) throw new Error('页面不存在');
      return { data: await fsp.readFile(path.join(book.path, name)), name };
    }

    const session = await this.getSession(book.path);
    if (index >= session.pageCount) throw new Error('页面不存在');
    const name = session.pageNames()[index] || '';
    return { data: await session.read(index), name };
  }

  // ---------------- 阅读状态 ----------------

  setProgress(bookId, page, total, doublePage = false) {
    const book = this.bookById(bookId);
    if (!book) return null;
    const pageTotal = clamp(total || book.pageCount, 1, 100000, Math.max(1, book.pageCount));
    const current = clamp(page, 0, pageTotal - 1, 0);
    // 续读定位到跨页的起始页，完成度按已显示的最后一页计算。
    const read = Math.min(pageTotal, current + (doublePage === true ? 2 : 1));

    this.state.progress[bookId] = {
      page: current,
      total: pageTotal,
      percent: Math.round(read / pageTotal * 100),
      finished: read === pageTotal,
      updatedAt: Date.now()
    };
    book.lastReadAt = this.state.progress[bookId].updatedAt;
    this.state.recent = [bookId, ...this.state.recent.filter((id) => id !== bookId)].slice(0, 60);
    this.scheduleStateSave();
    return this.state.progress[bookId];
  }

  markRead(bookId) {
    const book = this.bookById(bookId);
    if (!book) return null;
    return this.setProgress(bookId, Math.max(0, book.pageCount - 1), book.pageCount);
  }

  clearBookProgress(bookId) {
    delete this.state.progress[bookId];
    this.state.recent = this.state.recent.filter((id) => id !== bookId);
    const book = this.bookById(bookId);
    if (book) book.lastReadAt = 0;
    this.scheduleStateSave();
  }

  clearAllProgress() {
    this.state.progress = {};
    this.state.recent = [];
    for (const book of this.library.books) book.lastReadAt = 0;
    this.scheduleStateSave();
    return true;
  }

  toggleBookmark(bookId, page) {
    if (!this.bookById(bookId) || !Number.isSafeInteger(page) || page < 0) throw new Error('书签位置无效');
    const existing = this.state.bookmarks.find(
      (mark) => mark.bookId === bookId && mark.page === page
    );
    if (existing) {
      this.state.bookmarks = this.state.bookmarks.filter((mark) => mark.id !== existing.id);
      this.scheduleStateSave();
      return { bookmarked: false };
    }
    this.state.bookmarks.push({
      id: crypto.randomUUID(),
      bookId,
      page,
      note: '',
      createdAt: Date.now()
    });
    this.scheduleStateSave();
    return { bookmarked: true };
  }

  removeBookmark(id) {
    this.state.bookmarks = this.state.bookmarks.filter((mark) => mark.id !== id);
    this.scheduleStateSave();
    return true;
  }

  updateSettings(patch) {
    if (!patch || typeof patch !== 'object') return this.settings;
    const next = normalizeSettings(patch, this.settings);
    writeJsonAtomic(this.settingsFile, next);
    this.settings = next;
    return this.settings;
  }

  async revealBook(id) {
    const book = this.bookById(id);
    return book ? book.path : null;
  }
}

module.exports = { Library, DEFAULT_SETTINGS };
