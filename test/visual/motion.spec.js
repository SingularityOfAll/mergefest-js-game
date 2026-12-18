import { expect, test } from '@playwright/test';
import { startFixtureServer } from './serve.js';

let server;
test.beforeAll(async () => { server = await startFixtureServer(); });
test.afterAll(async () => { await server?.close(); });

async function mount(page, reducedMotion) {
  await page.emulateMedia({ reducedMotion });
  await page.goto(server.origin);
  await page.evaluate(async () => {
    await import('/src/index.js');
    const board = document.createElement('cross-to-the-mess');
    board.setAttribute('seed', '42');
    board.style.width = '720px';
    document.body.replaceChildren(board);
    const game = board.game;
    game.start();
    // Keep the real draw loop running at a fixed point in the blink cycle.
    game.step = () => {};
    game.state.safe = 0.95;
    const canvas = board.shadowRoot.querySelector('canvas');
    window.readState = () => {
      const { day, player, clock, score, lives, safe, paused } = game.state;
      return { day, player, clock, score, lives, safe, paused };
    };
    // Sample the bottom-centre tile separately from the bar above it.
    const crop = document.createElement('canvas');
    const { COLS } = await import('/src/game/config.js');
    window.playerPixels = () => {
      const tile = canvas.width / COLS;
      const x = (canvas.width - tile) / 2;
      crop.width = crop.height = tile;
      const ctx = crop.getContext('2d');
      ctx.drawImage(canvas, -x, tile - canvas.height);
      const player = crop.toDataURL();
      ctx.drawImage(canvas, -x, 2 * tile - canvas.height);
      const { data } = ctx.getImageData(0, 0, tile, tile);
      let bar = 0;
      for (let i = 0; i < data.length; i += 4) {
        // Count the bright mint fill, allowing for the board's vignette.
        if (data[i] < 150 && data[i + 1] > 220 && data[i + 2] > 185) bar++;
      }
      return { player, bar };
    };
  });
  await page.waitForFunction(() => document.body.firstElementChild.shadowRoot.querySelector('canvas').width === 720);
}

for (const initial of ['reduce', 'no-preference']) {
  test(`motion starts at ${initial} and follows changes during play and pause`, async ({ page }) => {
    await mount(page, initial);
    const other = initial === 'reduce' ? 'no-preference' : 'reduce';
    const read = () => page.evaluate(() => window.readState());
    const pixels = () => page.evaluate(() => window.playerPixels());
    const playing = await read();
    const first = await pixels();
    await page.emulateMedia({ reducedMotion: other });
    await expect.poll(async () => (await pixels()).player).not.toBe(first.player);
    expect(await read()).toEqual(playing);
    const second = await pixels();
    expect(first.bar > 0).toBe(initial === 'reduce');
    expect(second.bar > 0).toBe(other === 'reduce');

    await page.evaluate(() => document.querySelector('cross-to-the-mess').game.pause());
    const paused = await read();
    expect(paused.paused).toBe(true);
    await page.emulateMedia({ reducedMotion: initial });
    await expect.poll(pixels).toEqual(first);
    expect(await read()).toEqual(paused);
    await page.emulateMedia({ reducedMotion: other });
    await expect.poll(pixels).toEqual(second);
    expect(await read()).toEqual(paused);
  });
}

test('protection runs down without blinking and disappears at expiry', async ({ page }) => {
  await mount(page, 'reduce');
  const pixels = () => page.evaluate(() => window.playerPixels());
  const first = await pixels();
  await page.evaluate(() => { document.querySelector('cross-to-the-mess').game.state.safe = 0.42; });
  await expect.poll(async () => (await pixels()).bar).toBeLessThan(first.bar);
  expect((await pixels()).bar).toBeGreaterThan(0);
  expect((await pixels()).player).toBe(first.player);
  await page.evaluate(() => { document.querySelector('cross-to-the-mess').game.state.safe = 0; });
  await expect.poll(async () => (await pixels()).player).not.toBe(first.player);
  expect((await pixels()).bar).toBe(0);
});

test('a disconnected board stops listening for motion changes', async ({ page }) => {
  await mount(page, 'reduce');
  await page.evaluate(() => {
    const board = document.querySelector('cross-to-the-mess');
    board.remove();
    const canvas = board.shadowRoot.querySelector('canvas');
    canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
    window.changed = new Promise(resolve => {
      matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', () => resolve(), { once: true });
    });
  });
  const blank = await page.evaluate(() => window.playerPixels());
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => window.changed);
  expect(await page.evaluate(() => window.playerPixels())).toEqual(blank);
});

test('switching during a hit restores the steady frame even with shake remaining', async ({ page }) => {
  await mount(page, 'reduce');
  const pixels = () => page.evaluate(() => window.playerPixels().player);
  const protectedFrame = await pixels();
  await page.evaluate(() => {
    const { state } = document.querySelector('cross-to-the-mess').game;
    state.hurtAt = { ...state.player };
    state.safe = 0;
  });
  await expect.poll(pixels).not.toBe(protectedFrame);
  const steady = await pixels();
  await page.evaluate(() => {
    // Make normal frames shake by a predictable, non-zero amount.
    Math.random = () => 0.9;
    document.querySelector('cross-to-the-mess').game.state.shake = 0.35;
  });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect.poll(pixels).not.toBe(steady);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(pixels).toBe(steady);
});

test('knock-down pose and stars stay fixed only in reduced motion', async ({ page }) => {
  await page.goto(server.origin);
  const result = await page.evaluate(async () => {
    const { drawKnocked } = await import('/src/sprites/effects.js');
    const canvas = document.querySelector('canvas');
    const ctx = canvas.getContext('2d');
    function frame(age, still) {
      ctx.reset();
      ctx.translate(75, 75);
      ctx.scale(96, 96);
      drawKnocked(ctx, 0, age, still);
      return canvas.toDataURL();
    }
    const empty = canvas.toDataURL();
    return {
      visible: frame(0, true) !== empty,
      still: frame(0, true) === frame(0.18, true),
      animated: frame(0, false) !== frame(0.18, false),
    };
  });
  expect(result).toEqual({ visible: true, still: true, animated: true });
});
