import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright';
import { windowsBrowser } from './encode-webp.mjs';

async function availablePort() {
  const server = createServer();
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const port = server.address().port;
  await new Promise(done => server.close(done));
  return port;
}

async function ready(url, child) {
  for (let i = 0; i < 50; i++) {
    if (child.exitCode !== null) throw new Error('Test server exited: ' + child.exitCode);
    try { if ((await fetch(url, { signal: AbortSignal.timeout(500) })).ok) return; } catch {}
    await sleep(180);
  }
  throw new Error('Test server did not become ready');
}

await mkdir('.cache', { recursive: true });
const runtime = resolve(await mkdtemp('.cache/brain-smoke-'));
const apiPort = await availablePort();
const port = await availablePort();
const base = 'http://127.0.0.1:' + port;
const backend = spawn(process.env.THUNDERCAT_PYTHON || 'python',
  ['-m', 'backend.server', '--port', String(apiPort), '--frontend-port', String(port)],
  { env: { ...process.env, THUNDERCAT_MOCK: '1', THUNDERCAT_RUNTIME_DIR: runtime }, stdio: ['ignore', 'ignore', 'inherit'] });
const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(port)],
  { env: { ...process.env, THUNDERCAT_BACKEND_PORT: String(apiPort) }, stdio: ['ignore', 'ignore', 'inherit'] });
const external = [], errors = [];
let browser;

async function soak(duration, open) {
  let decisionRequests = 0, active = 0, maxActive = 0;
  const page = await open(page => {
    page.on('request', request => {
      if (request.url().endsWith('/api/decision')) { decisionRequests++; maxActive = Math.max(++active, maxActive); }
    });
    const finish = request => { if (request.url().endsWith('/api/decision')) active--; };
    page.on('requestfinished', finish);
    page.on('requestfailed', finish);
  });
  const cdp = await page.context().newCDPSession(page);
  const start = Date.now();
  const samples = [];
  for (let next = Math.min(12, duration);; next = Math.min(duration, next + 30)) {
    await sleep(Math.max(0, start + next * 1000 - Date.now()));
    await cdp.send('HeapProfiler.collectGarbage');
    const { usedSize } = await cdp.send('Runtime.getHeapUsage');
    const metrics = await page.locator('.diag-metrics').getAttribute('data-objects');
    const fps = Number((await page.locator('.diag-status').textContent()).match(/(\d+) FPS/)?.[1]);
    const log = JSON.parse(await readFile(resolve(runtime, 'outbox.json'), 'utf8'));
    samples.push({ seconds: next, heap_bytes: usedSize, objects: Number(metrics), fps,
      decisions: decisionRequests, active, pending: Object.keys(log.queue).length });
    if (next >= duration) break;
  }
  assert.equal(new Set(samples.map(s => s.objects)).size, 1);
  assert.ok(samples.every(s => s.fps >= 20 && s.pending <= 1200));
  assert.ok(samples.at(-1).heap_bytes < samples[0].heap_bytes + 6e6);
  assert.ok(maxActive <= 1);
  await writeFile('.cache/brain-sprint003-soak.json', JSON.stringify({ duration, maxActive, samples }, null, 2));
  await page.close();
  console.log('Mock soak passed: ' + duration + ' seconds, ' + decisionRequests + ' decisions.');
}

try {
  await ready('http://127.0.0.1:' + apiPort + '/api/health', backend);
  await ready(base + '/', vite);
  browser = await chromium.launch({ executablePath: process.env.THUNDERCAT_BROWSER || windowsBrowser });

  async function open(intercept) {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, acceptDownloads: true });
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    page.on('request', request => {
      const url = request.url();
      if (/^https?:/.test(url) && !url.startsWith(base + '/')) external.push(url);
    });
    if (intercept) await intercept(page);
    await page.goto(base + '/?debug');
    await page.locator('.viewport .status').waitFor();
    return page;
  }

  async function journal(page) {
    const wait = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Скачать журнал JSON' }).click();
    return JSON.parse(await readFile(await (await wait).path(), 'utf8'));
  }

  const first = await open();
  const diag = first.locator('.diag-brain');
  await diag.and(first.locator('[data-ai-mode="Hybrid AI"]')).waitFor();
  await diag.locator('[data-ai-applied=watch]').waitFor();
  assert.match(await first.locator('.viewport .status').textContent(), /горизонт|гор[уы]|осматрива|наблюден/i);
  assert.ok((await journal(first)).some(e => e.kind === 'ai_applied' && e.data.decision_source === 'mock'));
  await diag.scrollIntoViewIfNeeded();
  await first.locator('.diagnostics').evaluate(p => { p.scrollTop = p.querySelector('.diag-brain').offsetTop - 10; });
  await first.screenshot({ path: 'screenshots/ai-diagnostics.png' });
  const queued = JSON.parse(await readFile(resolve(runtime, 'outbox.json'), 'utf8'));
  assert.ok(Object.keys(queued.queue).some(key => key.startsWith('AI_Requests:')));
  await first.getByRole('button', { name: 'Записать тестовую ошибку' }).click();
  await first.getByRole('button', { name: 'Отправить очередь' }).click();
  assert.ok((await journal(first)).some(e => e.kind === 'error' && e.data.code === 'diagnostic_test'));
  await first.getByRole('button', { name: 'Выключить AI' }).click();
  await diag.and(first.locator('[data-ai-mode=Scripted]')).waitFor();
  await first.getByRole('button', { name: 'Включить AI' }).click();
  await first.getByRole('button', { name: 'Проверить fallback' }).click();
  await diag.and(first.locator('[data-ai-mode=Fallback]')).waitFor();
  await first.close();

  let release;
  let arrived;
  const waiting = new Promise(resolveReady => { arrived = resolveReady; });
  const hold = new Promise(resolveHold => { release = resolveHold; });
  const stale = await open(page => page.route('**/api/decision', async route => {
    const response = await route.fetch();
    arrived();
    await hold;
    await route.fulfill({ response });
  }));
  await waiting;
  await stale.locator('[data-action=call]').click();
  release();
  await stale.locator('.diag-brain').getByText('stale', { exact: true }).first().waitFor();
  assert.ok((await journal(stale)).some(e => e.kind === 'ai_rejected' && e.data.reason === 'stale'));
  await stale.close();

  const invalid = await open(page => page.route('**/api/decision', async route => {
    const response = await route.fetch();
    const original = await response.json();
    await route.fulfill({ response, json: { ...original, decision: { ...original.decision, action: 'shell' } } });
  }));
  await invalid.locator('.diag-brain').getByText('incompatible', { exact: true }).first().waitFor();
  assert.ok(!(await journal(invalid)).some(e => e.kind === 'ai_applied'));
  await invalid.keyboard.press('Control+Shift+KeyG');
  await invalid.locator('.diag-guard[data-guard-phase=entering]').waitFor();
  await invalid.locator('.guard-line').waitFor();
  await invalid.locator('.diag-guard[data-guard-phase=inactive]').waitFor({ timeout: 20000 });
  await invalid.close();

  const offline = await open(page => page.route('**/api/status?*', route => route.fulfill({ json: { backend: false } })));
  await offline.locator('.diag-brain').getByText('backend_unavailable', { exact: true }).waitFor();
  await offline.locator('[data-action=pet]').click();
  assert.match(await offline.locator('.viewport .status').textContent(), /мурч|одобрени|двигатель/i);
  const dims = await offline.evaluate(() => [document.documentElement.scrollWidth <= innerWidth,
    document.documentElement.scrollHeight <= innerHeight]);
  assert.deepEqual(dims, [true, true]);
  const duration = Number(process.env.THUNDERCAT_BRAIN_SOAK_SECONDS ?? 0);
  if (duration > 0) await soak(duration, open);
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log('Mock API: valid execution, stale/invalid rejection, fallback, Gramapuma, diagnostics and local queue passed.');
} finally {
  await browser?.close();
  for (const child of [vite, backend]) if (child.exitCode === null) child.kill();
}

