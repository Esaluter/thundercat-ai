import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

export const windowsBrowser = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);

if (process.argv[1] && process.argv[1].endsWith('encode-webp.mjs')) {
  const browser = await chromium.launch({ executablePath: process.env.THUNDERCAT_BROWSER || windowsBrowser });
  try {
    const page = await browser.newPage();
    const source = 'asset-source/staging';
    for (const subdir of ['', 'cat', 'gramapuma']) {
      const dest = join('public/assets', subdir);
      await mkdir(dest, { recursive: true });
      for (const file of await readdir(join(source, subdir))) {
        if (!file.endsWith('.png')) continue;
        const data = await readFile(join(source, subdir, file));
        const webp = await page.evaluate(async base64 => {
          const image = new Image();
          image.src = 'data:image/png;base64,' + base64;
          await image.decode();
          const canvas = document.createElement('canvas');
          canvas.width = image.width;
          canvas.height = image.height;
          canvas.getContext('2d').drawImage(image, 0, 0);
          return canvas.toDataURL('image/webp', .94);
        }, data.toString('base64'));
        if (!webp.startsWith('data:image/webp;base64,')) throw new Error('Chromium cannot encode WebP');
        await writeFile(join(dest, file.replace(/\.png$/, '.webp')), Buffer.from(webp.split(',')[1], 'base64'));
      }
    }
  } finally { await browser.close(); }
}
