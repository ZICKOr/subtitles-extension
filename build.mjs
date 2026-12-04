import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const rootDir = path.resolve(import.meta.dirname);
const srcDir = path.join(rootDir, 'src');
const distDir = path.join(rootDir, 'dist');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function copyFile(src, dest) {
  ensureDir(path.dirname(dest));
  fs.copyFileSync(src, dest);
}

// --- Pure Node PNG generator for extension icons ---
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function generateIconPng(size) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  const r = size * 0.22;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0; // filter type None
    for (let x = 0; x < size; x++) {
      const px = rowStart + 1 + x * 4;
      // Rounded rect distance
      const cx = Math.max(r, Math.min(size - 1 - r, x));
      const cy = Math.max(r, Math.min(size - 1 - r, y));
      const dist = Math.hypot(x - cx, y - cy);
      if (dist > r + 0.5) {
        raw[px] = 0;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 0;
        continue;
      }

      const alpha = dist > r - 0.5 ? Math.round((r + 0.5 - dist) * 255) : 255;

      // Diagonal indigo -> violet gradient
      const t = (x + y) / (2 * size);
      let R = Math.round(59 + t * (139 - 59));
      let G = Math.round(130 + t * (92 - 130));
      let B = Math.round(246 + t * (246 - 246));

      // Normalized coordinates
      const nx = x / size;
      const ny = y / size;

      // Draw cinema subtitle frame + two crisp subtitle bars
      const inBoxBorder =
        nx >= 0.16 && nx <= 0.84 && ny >= 0.22 && ny <= 0.78 &&
        (nx <= 0.22 || nx >= 0.78 || ny <= 0.28 || ny >= 0.72);
      const inLine1 = nx >= 0.28 && nx <= 0.72 && ny >= 0.52 && ny <= 0.59;
      const inLine2 = nx >= 0.34 && nx <= 0.66 && ny >= 0.63 && ny <= 0.69;

      if (inBoxBorder) {
        R = 255;
        G = 255;
        B = 255;
      } else if (inLine1) {
        R = 250;
        G = 204;
        B = 21; // warm cinema subtitle yellow
      } else if (inLine2) {
        R = 255;
        G = 255;
        B = 255;
      }

      raw[px] = R;
      raw[px + 1] = G;
      raw[px + 2] = B;
      raw[px + 3] = alpha;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function copyOrtWasm() {
  const candidates = [
    path.join(rootDir, 'node_modules', 'onnxruntime-web', 'dist'),
    path.join(rootDir, 'node_modules', '@huggingface', 'transformers', 'dist'),
  ];
  const outDir = path.join(distDir, 'ort-wasm');
  ensureDir(outDir);
  let copied = 0;
  for (const dir of candidates) {
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir)) {
      if (
        file.startsWith('ort-wasm') &&
        (file.endsWith('.wasm') || file.endsWith('.mjs') || file.endsWith('.js'))
      ) {
        copyFile(path.join(dir, file), path.join(outDir, file));
        copied++;
      }
    }
  }
  console.log(`Copied ${copied} ONNX Runtime WASM/MJS runtime files to dist/ort-wasm/`);
}

function copyBundledModels() {
  const modelsSrc = path.join(srcDir, 'models');
  const modelsDst = path.join(distDir, 'models');
  if (!fs.existsSync(modelsSrc)) return;
  ensureDir(modelsDst);
  let copied = 0;
  function walk(dir, rel = '') {
    for (const entry of fs.readdirSync(dir)) {
      const src = path.join(dir, entry);
      const dst = path.join(modelsDst, rel, entry);
      const stat = fs.statSync(src);
      if (stat.isDirectory()) {
        ensureDir(dst);
        walk(src, path.join(rel, entry));
      } else {
        copyFile(src, dst);
        copied++;
      }
    }
  }
  walk(modelsSrc);
  if (copied > 0) console.log(`Copied ${copied} bundled model files to dist/models/`);
}

async function build() {
  if (!fs.existsSync(distDir)) {
    ensureDir(distDir);
  } else {
    for (const entry of fs.readdirSync(distDir)) {
      fs.rmSync(path.join(distDir, entry), { recursive: true, force: true });
    }
  }

  // Copy static files
  copyFile(path.join(srcDir, 'manifest.json'), path.join(distDir, 'manifest.json'));
  copyFile(path.join(srcDir, 'offscreen.html'), path.join(distDir, 'offscreen.html'));
  copyFile(path.join(srcDir, 'popup.html'), path.join(distDir, 'popup.html'));
  copyFile(path.join(srcDir, 'popup.css'), path.join(distDir, 'popup.css'));
  copyFile(path.join(srcDir, 'audio-processor.js'), path.join(distDir, 'audio-processor.js'));

  // Generate icons
  const iconsDir = path.join(distDir, 'icons');
  ensureDir(iconsDir);
  for (const size of [16, 48, 128]) {
    fs.writeFileSync(path.join(iconsDir, `icon${size}.png`), generateIconPng(size));
  }

  // Copy ONNX Runtime Web WASM files for local Whisper fallback (MV3 CSP compliant)
  copyOrtWasm();

  // Repo logo (same artwork as the extension icons, at large size)
  const assetsDir = path.join(rootDir, 'assets');
  ensureDir(assetsDir);
  fs.writeFileSync(path.join(assetsDir, 'logo.png'), generateIconPng(1024));

  // Copy any pre-bundled models from src/models/ into dist/models/
  copyBundledModels();

  // Bundle JS entry points
  await esbuild.build({
    entryPoints: {
      background: path.join(srcDir, 'background.js'),
      popup: path.join(srcDir, 'popup.js'),
      offscreen: path.join(srcDir, 'offscreen.js'),
    },
    outdir: distDir,
    bundle: true,
    format: 'esm',
    target: ['chrome120'],
    platform: 'browser',
    sourcemap: false,
    minify: false,
    define: {
      'process.env.NODE_ENV': '"production"',
    },
  });

  // Bundle content script as IIFE (classic script safe for chrome.scripting.executeScript)
  await esbuild.build({
    entryPoints: [path.join(srcDir, 'content.js')],
    outfile: path.join(distDir, 'content.js'),
    bundle: true,
    format: 'iife',
    target: ['chrome120'],
    platform: 'browser',
    sourcemap: false,
    minify: false,
  });

  console.log('Extension build complete -> dist/');
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
