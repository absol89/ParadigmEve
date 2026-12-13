import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = process.env.PARADIGMEVE_ICON_ROOT
  ? path.resolve(process.env.PARADIGMEVE_ICON_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ICO_SIZES = [256, 128, 64, 48, 32, 24, 16];
const EXTENSION_SIZES = [128, 48, 32, 16];
const MAC_CANVAS = 1024;
const MAC_CONTENT = 824;
const WINDOWS_ICON_SOURCE = path.join(root, 'artwork', 'icon.png');

function encodeIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const entries = [];
  let offset = 6 + images.length * 16;
  for (const { size, png } of images) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += png.length;
  }
  return Buffer.concat([header, ...entries, ...images.map((image) => image.png)]);
}

mkdirSync(path.join(root, 'build'), { recursive: true });
const windowsSource = readFileSync(WINDOWS_ICON_SOURCE);
const windowsMetadata = await sharp(windowsSource).metadata();
if (windowsMetadata.format !== 'png' || !windowsMetadata.width || !windowsMetadata.height) {
  throw new Error('artwork/icon.png must be a readable PNG image');
}
const windowsPngFor = async (size) => {
  // Preserve the user's exact bytes at the native source size when possible. Other ICO frames are
  // faithful Lanczos resamples of the same image; no procedural drawing or alternate face is used.
  if (windowsMetadata.width === size && windowsMetadata.height === size) return windowsSource;
  return sharp(windowsSource)
    .resize({ width: size, height: size, fit: 'fill', kernel: sharp.kernel.lanczos3 })
    .png()
    .toBuffer();
};

const icoImages = await Promise.all(ICO_SIZES.map(async (size) => ({ size, png: await windowsPngFor(size) })));
writeFileSync(path.join(root, 'build', 'icon.ico'), encodeIco(icoImages));
writeFileSync(path.join(root, 'build', 'icon.png'), await windowsPngFor(1024));
writeFileSync(path.join(root, 'build', 'icon-preview.png'), await windowsPngFor(256));
writeFileSync(path.join(root, 'build', 'runtime-icon.png'), await windowsPngFor(256));
const macInset = (MAC_CANVAS - MAC_CONTENT) / 2;
writeFileSync(path.join(root, 'build', 'icon-macos.png'), await sharp(await windowsPngFor(MAC_CONTENT))
  .extend({ top: macInset, bottom: macInset, left: macInset, right: macInset, background: { r: 0, g: 0, b: 0, alpha: 0 } })
  .png()
  .toBuffer());
console.log(`Wrote ParadigmEve app icons (${ICO_SIZES.join(', ')} px Windows set, ${MAC_CONTENT}/${MAC_CANVAS} macOS grid)`);

const iconsDir = path.join(root, 'extension', 'icons');
mkdirSync(iconsDir, { recursive: true });
for (const size of EXTENSION_SIZES) writeFileSync(path.join(iconsDir, `icon${size}.png`), await windowsPngFor(size));
console.log(`Wrote ParadigmEve extension icons (${EXTENSION_SIZES.join(', ')} px)`);
