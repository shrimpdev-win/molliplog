import { chromium } from '@playwright/test';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Reuse the app's vector mascot, keeping installer artwork reproducible.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const icon = `data:image/svg+xml;base64,${(await readFile(path.join(root, 'app-icon.svg'))).toString('base64')}`;
const directory = path.join(root, 'src-tauri/installer');
await mkdir(directory, { recursive: true });
const browser = await chromium.launch();
const resolution = 4;
try {
  for (const [name, width, height, content] of [
    ['sidebar', 164, 314, `<h1>몰입로그</h1><p>나의 집중이<br>기록이 되는 시간</p><div class="orbit"><img src="${icon}"></div><div class="pill">집중하고 · 쉬고 · 기록하고</div><div class="footer"><i></i><i></i><i></i><br>작은 시작을 응원해요</div>`],
    ['header', 150, 57, `<div class="header"><img src="${icon}"><strong>몰입로그</strong></div>`],
  ]) {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: resolution });
    await page.setContent(`<html lang="ko"><meta charset="utf-8"><style>
      *{box-sizing:border-box}body{margin:0;background:#fff8f3;color:#4a3530;font-family:'Malgun Gothic',sans-serif;text-align:center}
      h1{font-size:27px;letter-spacing:-1px;margin:20px 0 6px;font-weight:800}
      p{font-size:12px;line-height:1.6;margin:0;color:#725044}.orbit{width:110px;height:110px;margin:12px auto;border-radius:50%;background:#ffe8df;border:1px solid #f7d5c9;display:grid;place-items:center}
      .orbit img{width:90px;height:90px}.pill{font-size:11px;color:#8f3e34;border-radius:12px;background:#ffe4dc;display:inline-block;padding:6px 7px;white-space:nowrap}
      .footer{font-size:11px;line-height:1.7;color:#725044;margin-top:8px}.footer i{display:inline-block;width:5px;height:5px;background:#eaa99c;border-radius:50%;margin:0 3px}.footer i:nth-child(2){background:#f0c9b8}.footer i:nth-child(3){background:#f4ded1}
      .header{display:flex;align-items:center;gap:7px;height:57px;text-align:left;padding:4px}.header img{width:44px;height:44px}.header strong{font-size:20px;letter-spacing:-.6px;white-space:nowrap}
    </style>${content}</html>`);
    await page.evaluate(() => document.fonts.ready);
    const png = await page.screenshot();
    const bitmapWidth = width * resolution, bitmapHeight = height * resolution;
    const rgba = await page.evaluate(async ({ base64, width, height }) => {
      const image = new Image(); image.src = `data:image/png;base64,${base64}`; await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0, width, height);
      return Array.from(ctx.getImageData(0, 0, width, height).data);
    }, { base64: png.toString('base64'), width: bitmapWidth, height: bitmapHeight });
    // NSIS accepts uncompressed 24-bit Windows BMP, bottom row first.
    const stride = Math.ceil(bitmapWidth * 3 / 4) * 4;
    const bmp = Buffer.alloc(54 + stride * bitmapHeight);
    bmp.write('BM'); bmp.writeUInt32LE(bmp.length, 2); bmp.writeUInt32LE(54, 10);
    bmp.writeUInt32LE(40, 14); bmp.writeInt32LE(bitmapWidth, 18); bmp.writeInt32LE(bitmapHeight, 22);
    bmp.writeUInt16LE(1, 26); bmp.writeUInt16LE(24, 28); bmp.writeUInt32LE(stride * bitmapHeight, 34);
    for (let y = 0; y < bitmapHeight; y++) for (let x = 0; x < bitmapWidth; x++) {
      const source = (y * bitmapWidth + x) * 4, target = 54 + (bitmapHeight - 1 - y) * stride + x * 3;
      bmp[target] = rgba[source + 2]; bmp[target + 1] = rgba[source + 1]; bmp[target + 2] = rgba[source];
    }
    await writeFile(path.join(directory, `${name}.bmp`), bmp);
    await page.close();
    console.log(`Created ${name}.bmp (${bitmapWidth} x ${bitmapHeight})`);
  }
} finally { await browser.close(); }
