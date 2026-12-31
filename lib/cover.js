// 封面缩略图：用 Electron nativeImage 生成小尺寸 JPEG，加快书架加载
const fs = require('node:fs');
const path = require('node:path');

const COVER_WIDTH = 360;

function makeCover(source) {
  if (!process.versions.electron) return null;
  try {
    const { nativeImage } = require('electron');
    const image = Buffer.isBuffer(source)
      ? nativeImage.createFromBuffer(source)
      : nativeImage.createFromPath(source);
    if (image.isEmpty()) return null;
    const { width } = image.getSize();
    const resized = width > COVER_WIDTH ? image.resize({ width: COVER_WIDTH, quality: 'good' }) : image;
    return resized.toJPEG(82);
  } catch {
    return null;
  }
}

function saveCover(dir, bookId, jpeg) {
  if (!jpeg) return false;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${bookId}.jpg`);
    fs.writeFileSync(file + '.tmp', jpeg);
    fs.renameSync(file + '.tmp', file);
    return true;
  } catch {
    return false;
  }
}

module.exports = { makeCover, saveCover };
