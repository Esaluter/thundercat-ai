import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright';
import { windowsBrowser } from './encode-webp.mjs';
import { serveBuild } from './browser-server.mjs';

const minutes = Number(process.env.THUNDERCAT_SOAK_MINUTES ?? 30);
assert.ok(Number.isFinite(minutes) && minutes > 0);
const server = await serveBuild();
const samples = [];
const errors = [];
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.THUNDERCAT_BROWSER || windowsBrowser, headless: true });
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const initial = Date.now();
  await page.goto(server.url + '?debug', { waitUntil: 'networkidle' });
  await page.locator('.viewport .status').waitFor();
  const readyMs = Date.now() - initial;
  const start = Date.now();
  await page.keyboard.press('F2');
  const cdp = await page.context().newCDPSession(page);
  console.log('Soak started. Ready in ' + readyMs + ' ms; running for ' + minutes + ' minutes.');
  const interval = Math.min(60000, minutes * 60000 / 3);
  let next = start + Math.min(20000, interval);
  while (true) {
    await sleep(Math.max(0, next - Date.now()));
    await page.keyboard.press('F2');
    const diag = page.locator('.diag-status');
    const metrics = page.locator('.diag-metrics');
    const diagText = await diag.textContent();
    await cdp.send('HeapProfiler.collectGarbage');
    const mem = await cdp.send('Runtime.getHeapUsage');
    const sample = {
      seconds: Math.round((Date.now() - start) / 1000),
      simSeconds: Number(diagText.match(/(\d+) s$/)?.[1]),
      fps: Number(diagText.match(/(\d+) FPS/)?.[1]),
      objects: Number(await metrics.getAttribute('data-objects')),
      particles: Number(await metrics.getAttribute('data-particles')),
      heapBytes: mem.usedSize,
      guard: await page.locator('.diag-guard').getAttribute('data-guard-phase'),
      logCount: Number((await page.locator('.event-log summary').textContent()).match(/\((\d+)\)/)?.[1]),
    };
    await page.keyboard.press('F2');
    samples.push(sample);
    console.log(JSON.stringify(sample));
    assert.ok(sample.fps >= 20 && sample.particles <= 95 && sample.logCount <= 140);
    if (sample.seconds * 1000 >= minutes * 60000 && Date.now() >= start + minutes * 60000) break;
    next = Math.min(next + interval, start + minutes * 60000 + 70);
  }
  assert.equal(new Set(samples.map(s => s.objects)).size, 1);
  assert.ok(samples.at(-1).simSeconds > 60 * minutes * .8);
  assert.ok(samples.at(-1).heapBytes < samples[0].heapBytes + 6e6);
  assert.deepEqual(errors, []);
  await mkdir('.cache', { recursive: true });
  await writeFile('.cache/soak-sprint002.json', JSON.stringify({ readyMs, minutes, samples, errors }, null, 2));
} finally {
  await browser?.close();
  await server.close();
}
