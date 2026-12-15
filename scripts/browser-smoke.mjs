import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { windowsBrowser } from './encode-webp.mjs';
import { serveBuild } from './browser-server.mjs';

const server = await serveBuild();
const errors = [];
const external = [];
const imageResponses = new Map();
let browser;

function observe(page) {
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('requestfailed', request => errors.push(request.url() + ': ' + request.failure()?.errorText));
  page.on('request', request => {
    const url = request.url();
    if (/^https?:/.test(url) && !url.startsWith(server.url)) external.push(url);
  });
  page.on('response', response => {
    if (response.status() >= 400) errors.push(response.url() + ': ' + response.status());
    if (/\.(webp|jpg|png)$/.test(response.url())) imageResponses.set(response.url(), response.status());
  });
}

async function fit(page, desktop) {
  const dimensions = await page.evaluate(() => {
    const canvas = document.querySelector('canvas').getBoundingClientRect();
    const toolbar = document.querySelector('.actions').getBoundingClientRect();
    const header = document.querySelector('.topbar').getBoundingClientRect();
    return {
      width: innerWidth, height: innerHeight, scrollWidth: document.documentElement.scrollWidth,
      scrollHeight: document.documentElement.scrollHeight, canvas: canvas.toJSON(), toolbar: toolbar.toJSON(), header: header.toJSON(),
    };
  });
  assert.ok(dimensions.scrollWidth <= dimensions.width, JSON.stringify(dimensions));
  assert.ok(Math.abs(dimensions.canvas.width / dimensions.canvas.height - 1024 / 600) < .012);
  assert.ok(dimensions.header.right <= dimensions.width && dimensions.toolbar.right <= dimensions.width);
  if (desktop) {
    assert.ok(dimensions.scrollHeight <= dimensions.height, JSON.stringify(dimensions));
    assert.ok(dimensions.toolbar.bottom <= dimensions.height, JSON.stringify(dimensions));
  }
}

async function verifyAtlases(page, paths) {
  const results = await page.evaluate(async paths => {
    return Promise.all(paths.map(async path => {
      const img = new Image();
      img.src = new URL('assets/' + path + '.webp', document.baseURI).href;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const cell = 192;
      const counts = Array.from({ length: 8 }, (_, i) => {
        const { data } = ctx.getImageData(i % 4 * cell, Math.floor(i / 4) * cell, cell, cell);
        let opaque = 0;
        let border = 0;
        for (let byte = 3; byte < data.length; byte += 4) {
          if (data[byte] < 24) continue;
          opaque++;
          const pixel = (byte - 3) / 4;
          if (pixel % cell === 0 || pixel % cell === cell - 1 || pixel < cell || pixel >= cell * (cell - 1)) border++;
        }
        return [opaque, border];
      });
      return [path, img.width, img.height, counts];
    }));
  }, paths);
  for (const [path, w, h, frames] of results) {
    assert.deepEqual([w, h], [768, 384]);
    for (const [pixels, border] of frames) {
      assert.ok(pixels > 650, 'Mostly empty frame in ' + path);
      assert.equal(border, 0, 'Opaque atlas edge in ' + path);
    }
  }
}

async function startRecording(page) {
  return page.evaluate(() => {
    if (!globalThis.MediaRecorder?.isTypeSupported('video/webm;codecs=vp8')) return false;
    const source = document.querySelector('canvas');
    const output = document.createElement('canvas');
    output.width = 864;
    output.height = 506;
    const context = output.getContext('2d');
    const stream = output.captureStream(25);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8', videoBitsPerSecond: 820000 });
    const chunks = [];
    recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    const draw = () => {
      context.drawImage(source, 0, 0, output.width, output.height);
      const line = document.querySelector('.guard-line')?.textContent;
      if (!line) return;
      context.font = 'bold 15px Segoe UI';
      const width = context.measureText(line).width + 24;
      const center = 518;
      context.fillStyle = '#f5e0b6';
      context.beginPath();
      context.roundRect(center - width / 2, 284, width, 30, 7);
      context.fill();
      context.fillStyle = '#2a221b';
      context.textAlign = 'center';
      context.fillText(line, center, 304);
    };
    draw();
    const frames = setInterval(draw, 40);
    recorder.start();
    window.finishParadeRecording = () => new Promise(resolve => {
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.readAsDataURL(new Blob(chunks, { type: recorder.mimeType }));
      };
      clearInterval(frames);
      recorder.stop();
    });
    return true;
  });
}

async function saveRecording(page) {
  const base64 = await page.evaluate(() => window.finishParadeRecording());
  await writeFile('screenshots/guard.webm', Buffer.from(base64, 'base64'));
}

try {
  browser = await chromium.launch({ executablePath: process.env.THUNDERCAT_BROWSER || windowsBrowser });
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, acceptDownloads: true });
  const page = await context.newPage();
  await page.addInitScript(() => {
    let seed = 28711;
    Math.random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
  });
  observe(page);
  await mkdir('screenshots', { recursive: true });
  const launch = Date.now();
  await page.goto(server.url);
  await page.locator('.viewport .status').waitFor();
  const ready = Date.now() - launch;
  assert.equal(await page.locator('canvas').count(), 1);
  await page.screenshot({ path: 'screenshots/desktop.png' });
  const hasFavicon = await page.evaluate(async () => {
    const icons = [...document.querySelectorAll('link[rel="icon"]')];
    return Promise.all(icons.map(async icon => {
      const image = new Image();
      image.src = icon.href;
      await image.decode();
      return [new URL(icon.href).pathname, image.naturalWidth, image.naturalHeight];
    }));
  });
  assert.deepEqual(hasFavicon, ['/thundercat-ai/assets/icon-16.png', '/thundercat-ai/assets/icon-32.png'].map((p, i) => [p, 16 * (i + 1), 16 * (i + 1)]));
  assert.equal(imageResponses.size, 34);
  assert.deepEqual([...imageResponses.values()], Array(34).fill(200));

  const canvas = await page.locator('canvas').elementHandle();
  for (const [width, height] of [[1920,1080], [1366,768], [1280,720], [1024,768]]) {
    await page.setViewportSize({ width, height });
    await fit(page, true);
    assert.ok(await canvas.evaluate(element => element === document.querySelector('canvas')));
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  console.log('Ready in %d ms. Four desktop sizes, live resize, nested path, 34 images and favicon passed.', ready);

  const panel = page.locator('.diagnostics');
  const debug = panel.locator('.diag-status');
  const guard = panel.locator('.diag-guard');
  async function diagnostics(open) {
    if ((await panel.count() > 0) !== open) await page.keyboard.press('F2');
    await panel.waitFor({ state: open ? 'visible' : 'hidden' });
  }
  const reset = () => panel.getByRole('button', { name: 'Сбросить состояние' }).click();
  await diagnostics(true);
  const catAnimator = panel.locator('select').first();
  const guardAnimator = guard.locator('select');
  const cats = (await catAnimator.locator('option').allTextContents()).slice(1);
  const guards = (await guardAnimator.locator('option').allTextContents()).slice(1);
  assert.equal(cats.length, 21);
  assert.deepEqual(guards, ['idle', 'marching', 'screaming']);
  await verifyAtlases(page, [...cats.map(key => 'cat/' + key), ...guards.map(key => 'gramapuma/' + key)]);
  for (const key of cats) {
    await catAnimator.selectOption(key);
    assert.equal(await debug.getAttribute('data-animation'), key);
    await page.waitForTimeout(140);
  }
  for (const key of guards) {
    await guardAnimator.selectOption(key);
    await guard.and(page.locator('[data-guard-animation="' + key + '"][data-guard-phase="preview"]')).waitFor();
    await page.waitForTimeout(140);
  }
  await guardAnimator.selectOption('');
  await panel.getByLabel('Границы и препятствия').check();
  await page.screenshot({ path: 'screenshots/diagnostics.png' });
  await panel.getByLabel('Границы и препятствия').uncheck();
  console.log('24 playable clips, 192 nonempty frames with clear atlas edges; diagnostics captured.');

  for (const [dir, expected, idle, coord] of [
    ['left', 'walk', 'idle', 'x'], ['right', 'walk', 'idle', 'x'],
    ['front', 'walk_front', 'idle_front', 'y'], ['back', 'walk_back', 'idle_back', 'y'],
  ]) {
    await panel.locator('[data-direction-test="' + dir + '"]').click();
    assert.equal(await debug.getAttribute('data-animation'), expected);
    const first = Number(await debug.getAttribute('data-' + coord));
    await page.waitForFunction(({ idle, dir }) => {
      const d = document.querySelector('.diag-status').dataset;
      return d.animation === idle && d.direction === dir && d.moving === 'false';
    }, { idle, dir });
    const final = Number(await debug.getAttribute('data-' + coord));
    assert.ok((dir === 'left' || dir === 'back' ? first - final : final - first) > 70);
  }

  for (const action of ['call', 'pet', 'play', 'show', 'leave']) {
    await reset();
    await diagnostics(false);
    await page.locator('[data-action="' + action + '"]').click();
    await diagnostics(true);
  }
  await reset();
  await diagnostics(false);
  await page.getByRole('button', { name: 'Цветочный горшок' }).click();
  await page.locator('.viewport .status').filter({ hasText: /исследован|расследован|улик|подозрительно/i }).waitFor();
  await diagnostics(true);
  await reset();
  await diagnostics(false);
  await page.locator('[data-action=feed]').click();
  await diagnostics(true);
  await debug.and(page.locator('[data-animation=eat][data-moving=false]')).waitFor();
  assert.equal(await debug.getAttribute('data-direction'), 'right');
  assert.equal(await debug.getAttribute('data-x'), '303');
  await diagnostics(false);
  await page.waitForTimeout(270);
  await page.screenshot({ path: 'screenshots/feeding.png' });
  await diagnostics(true);
  await debug.and(page.locator('[data-animation=lie_front]')).waitFor();

  const weather = panel.locator('select').nth(1);
  const lightness = () => page.locator('canvas').evaluate(canvas =>
    [...canvas.getContext('2d').getImageData(350, 120, 1, 1).data].slice(0, 3).reduce((a, b) => a + b, 0));
  await weather.selectOption('calm');
  const clear = await lightness();
  await weather.selectOption('low');
  await page.locator('.weather-low').waitFor();
  await page.waitForTimeout(1450);
  const overcast = await lightness();
  assert.ok(overcast < clear - 12);
  await weather.selectOption('storm');
  await page.locator('.weather-storm').waitFor();
  await page.waitForTimeout(1650);
  assert.ok(await lightness() < overcast - 25);
  await reset();
  await diagnostics(false);
  for (let i = 0; i < 3; i++) await page.locator('[data-action=tease]').click();
  await page.locator('.weather-storm').waitFor();
  await page.waitForTimeout(1750);
  await page.screenshot({ path: 'screenshots/storm.png' });
  await page.locator('[data-action=leave]').click();
  await page.locator('[data-action=leave]').click();
  await page.locator('.weather-storm').waitFor({ state: 'hidden' });
  console.log('Four directions, all seven actions, meal and weather transitions passed.');

  await diagnostics(true);
  await reset();
  const objectsBefore = await panel.locator('.diag-metrics').getAttribute('data-objects');
  await diagnostics(false);
  const recording = await startRecording(page);
  await page.keyboard.press('Control+Shift+KeyG');
  await page.keyboard.press('Control+Shift+KeyG');
  await page.waitForTimeout(1550);
  await page.screenshot({ path: 'screenshots/guard-marching.png' });
  await page.locator('.guard-line').waitFor();
  await page.waitForTimeout(250);
  await page.screenshot({ path: 'screenshots/guard-speaking.png' });
  await page.screenshot({ path: 'screenshots/startled.png', clip: await page.locator('.viewport').boundingBox() });
  await diagnostics(true);
  await debug.and(page.locator('[data-animation=scared]')).waitFor();
  await guard.and(page.locator('[data-guard-phase=inactive]')).waitFor();
  assert.notEqual(await debug.getAttribute('data-animation'), 'scared');
  if (recording) await saveRecording(page);
  for (let index = 0; index < 2; index++) {
    await guard.getByRole('button', { name: 'Вызвать Грамапуму' }).click();
    await guard.and(page.locator('[data-guard-phase=entering]')).waitFor();
    await guard.and(page.locator('[data-guard-phase=inactive]')).waitFor({ timeout: 22000 });
    assert.equal(await panel.locator('.diag-metrics').getAttribute('data-objects'), objectsBefore);
  }
  console.log('Secret trigger survived duplicate input. Three complete visits and normal behavior recovered.');

  const downloadWait = page.waitForEvent('download');
  await panel.getByRole('button', { name: 'Скачать журнал JSON' }).click();
  const download = await downloadWait;
  const journal = JSON.parse(await readFile(await download.path(), 'utf8'));
  for (const kind of ['session_start', 'session_duration', 'interaction', 'reaction', 'state', 'weather',
    'meal_start', 'meal_end', 'storm_start', 'storm_end', 'guard_start', 'guard_line', 'guard_end', 'cat_startled', 'diagnostic']) {
    assert.ok(journal.some(event => event.kind === kind), 'missing ' + kind);
  }
  assert.equal(journal.filter(event => event.kind === 'guard_start' && event.data.source === 'secret').length, 1);
  assert.equal(journal.filter(event => event.kind === 'guard_end' && event.data.reason === 'complete').length, 3);
  assert.ok(!journal.some(event => event.kind === 'error'));
  await diagnostics(false);

  await page.locator('summary[title="Настройки"]').click();
  await page.getByLabel('Молнии и сильный дождь').uncheck();
  await page.locator('summary[title="Настройки"]').click();
  await page.getByRole('button', { name: 'Звук', pressed: false }).click();
  await page.getByRole('button', { name: 'Звук', pressed: true }).waitFor();
  await page.getByRole('button', { name: 'На весь экран' }).click();
  await page.getByRole('button', { name: 'Выйти из полноэкранного режима' }).click();
  await page.getByRole('button', { name: 'Русский / English' }).click();
  await page.reload();
  await page.getByRole('heading', { name: 'The Edge of the World' }).waitFor();
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  await page.getByRole('button', { name: 'Sound', pressed: true }).waitFor();
  await page.getByRole('button', { name: 'Sound', pressed: true }).click();
  await page.locator('summary[title="Settings"]').click();
  assert.equal(await page.getByLabel('Lightning and heavy rain').isChecked(), false);
  await page.locator('summary[title="Settings"]').click();

  await page.keyboard.press('F2');
  const secondTab = await page.context().newPage();
  await secondTab.bringToFront();
  const nativeHidden = await page.evaluate(() => document.hidden);
  if (!nativeHidden) {
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
  }
  const paused = await page.locator('.diag-status').textContent();
  await page.waitForTimeout(1150);
  assert.equal(await page.locator('.diag-status').textContent(), paused);
  if (!nativeHidden) {
    await page.evaluate(() => {
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    });
  }
  await secondTab.close();
  await page.bringToFront();
  await page.waitForFunction(before => document.querySelector('.diag-status').textContent !== before, paused);
  console.log('Visibility pause passed via ' + (nativeHidden ? 'a second browser tab.' : 'Chromium visibility-event emulation.'));

  for (const [width,height] of [[390,844], [360,800]]) {
    const mobile = await browser.newPage({ viewport: { width, height }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    observe(mobile);
    await mobile.goto(server.url);
    await mobile.locator('.viewport .status').waitFor();
    await fit(mobile, false);
    await mobile.getByRole('button', { name: 'Погладить' }).tap();
    await mobile.locator('.viewport .status').filter({ hasText: /мурч|Одобрение|двигатель/ }).waitFor();
    if (width === 390) await mobile.screenshot({ path: 'screenshots/mobile.png' });
    await mobile.locator('summary[title="Настройки"]').tap();
    await mobile.getByLabel('Молнии и сильный дождь').uncheck();
    await mobile.close();
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log('Both mobile sizes, fullscreen, RU/EN, three saved preferences, JSON export and zero external requests passed.');
} finally {
  await browser?.close();
  await server.close();
}
