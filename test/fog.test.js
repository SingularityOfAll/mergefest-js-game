import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame } from '../src/game/game.js';
import { generateDay, SPEED_RANGE } from '../src/game/level.js';
import { COLS, ROWS, HOP_TIME, dayDifficulty } from '../src/game/config.js';
import { KINDS } from '../src/game/kinds.js';
import { SIGHT, createFog, fogAt } from '../src/sprites/nights.js';
import { createRenderer } from '../src/render.js';

const DEMO = 35982; // has fog on day 6
const CLEAR = 0.1; // this much fog is hardly there
const HAZY = 0.6; // this much still shows what's behind it
const FRAME = 1 / 60;
const fastest = (kind, day) => KINDS[kind].speed * dayDifficulty(day).speed * SPEED_RANGE[1];

test('a foggy day is built like a clear one', () => {
  const { night, lanes } = generateDay(6, DEMO);
  assert.equal(night, 'fog');
  for (const lane of lanes) assert.ok(!lane.puddles && lane.kind !== 'crowd');
});

// Plays it out with the real rules: one thing on the board, at every distance,
// and a student who waits or takes one step at some moment. If it's a hit within
// a second, all of that thing that's on the board was in the clear to begin with.
test('on day 15, whatever hits you within a second of now is in the clear', () => {
  const game = createGame({ seed: 5, day: 15 });
  const { state } = game;
  for (const lane of state.level.lanes) Object.assign(lane, { trees: [], blocks: [], snacks: [], ents: [], nap: null });
  const row = 12;

  function hitsWithinASecond(lane, thing, col, [dc, dr], wait) {
    Object.assign(state, { mode: 'play', lives: 3, clock: 0, hurt: 0, hurtAt: null, safe: 0, fx: [], queued: null });
    Object.assign(state.player, { col, row, fromCol: col, fromRow: row, hop: 1, slide: false });
    lane.ents = [thing];
    const from = thing.x;
    for (let i = 0; i < 60; i++) {
      if (i === wait) game.move(dc, dr);
      game.step(FRAME);
      // Something that left on the far side and came back in wasn't far away in
      // the fog: it was off the board, as on a clear night.
      if (state.hurtAt) return (thing.x - from) * lane.dir >= 0;
    }
    return false;
  }

  for (const [kind, { len }] of Object.entries(KINDS)) {
    let hits = 0;
    for (const dir of [1, -1]) {
      for (const [dc, dr] of [[0, 0], [1, 0], [-1, 0], [0, -1], [0, 1]]) {
        const lane = state.level.lanes[row + dr];
        Object.assign(lane, { kind, dir, speed: fastest(kind, 15) });
        for (const col of [1, 7, 13]) {
          for (const wait of [0, 30, 52]) {
            for (let x = -len; x < COLS; x += 0.2) {
              if (!hitsWithinASecond(lane, { x, len, phase: 0, look: 0 }, col, [dc, dr], wait)) continue;
              hits += 1;
              for (const part of [Math.max(0, x), Math.min(COLS, x + len)]) {
                const fog = fogAt(part - (col + 0.5), Math.abs(dr) + 0.4);
                assert.ok(fog <= CLEAR, `${kind} ${(part - col - 0.5).toFixed(1)} tiles away is ${fog.toFixed(2)} in fog`);
              }
            }
          }
        }
        lane.ents = [];
      }
    }
    assert.ok(hits > 50, `${kind} only hit ${hits} times`);
  }
});

// The same for a student who runs the whole second. Each step is HOP_TIME, so
// they get up to nine tiles away, and what's coming there must still show.
test('on day 15, whatever you could run into within a second shows through the fog', () => {
  const steps = Math.floor(1 / HOP_TIME);
  for (const [kind, { len }] of Object.entries(KINDS)) {
    for (let up = 0; up <= steps; up++) {
      const far = fastest(kind, 15) + 0.2 + len + (steps - up); // the other steps go sideways
      const fog = fogAt(Math.min(far, COLS - 0.5), up + 0.4);
      assert.ok(fog <= HAZY, `${kind} ${up} rows up is ${fog.toFixed(2)} in fog`);
    }
  }
});

test('the delivery rider is the fastest thing from day 3, and the fog leaves room for it', () => {
  for (let day = 3; day <= 15; day++) {
    for (const kind of Object.keys(KINDS)) {
      if (kind !== 'delivery') assert.ok(fastest('delivery', day) > fastest(kind, day), `${kind} on day ${day}`);
    }
  }
  const needs = 0.5 + fastest('delivery', 15) * (1 + HOP_TIME) + KINDS.delivery.len;
  assert.ok(needs > 13.3 && needs < 13.4, `${needs} tiles`);
  for (const y of [0, 1.4]) assert.ok(fogAt(needs, y) <= CLEAR, 'clear in the next rows too');
});

test('the sight distance covers the fastest thing on every day, however late', () => {
  for (const day of [1, 15, 16, 100]) {
    for (const [kind, { len }] of Object.entries(KINDS)) {
      assert.ok(SIGHT >= fastest(kind, day) * (1 + HOP_TIME) + len, `${kind} on day ${day}`);
    }
  }
  for (const y of [0, 1.5]) assert.ok(fogAt(SIGHT, y) <= CLEAR + 1e-9);
});

test('fog gets thicker with distance, and hides what is far away', () => {
  for (const [dc, dr] of [[1, 0], [0, 1], [1, 1]]) {
    for (let d = 0; d < 30; d += 0.5) assert.ok(fogAt(dc * (d + 0.5), dr * (d + 0.5)) >= fogAt(dc * d, dr * d));
  }
  assert.equal(fogAt(0, 0), 0);
  assert.ok(fogAt(0, 5) > 0.3, 'shows on a computer, where you see about five rows ahead');
  assert.ok(fogAt(0, ROWS) >= 0.9);
});

// A canvas that draws nothing and notes what it's asked to do. Any canvas made
// with document.createElement goes into `made`.
function fakeCanvas() {
  const fills = [];
  const calls = [];
  const own = { transform: null, globalCompositeOperation: 'source-over' };
  const ctx = new Proxy(own, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === 'setTransform') return (...m) => (target.transform = m);
      if (key === 'fillRect') return () => fills.push({ m: target.transform, how: target.globalCompositeOperation });
      return (...args) => {
        calls.push({ key, args, stroke: target.strokeStyle });
        return { addColorStop() {}, width: 10 };
      };
    },
  });
  return { getContext: () => ctx, width: 0, height: 0, fills, calls };
}

function fakePage(t) {
  const made = [];
  globalThis.document = { createElement: () => (made.push(fakeCanvas()), made[made.length - 1]) };
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' });
  t.after(() => ['document', 'getComputedStyle'].forEach((key) => delete globalThis[key]));
  return made;
}

function demo() {
  const game = createGame({ seed: DEMO, day: 6 });
  return { game, state: game.state };
}

function board(width, height = 500) {
  const canvas = fakeCanvas();
  const renderer = createRenderer(canvas);
  renderer.resize({ width, height, dpr: 1 });
  return [canvas, renderer];
}

// The fog layer is a quarter of the board's size; the renderer makes other canvases too.
const fogLayer = (made, width) => made.find((c) => c.width === Math.ceil(width / 4));

// The fills of the fog layer in one frame, drawn by the real renderer.
function fogFrames(t, { reduced, width = 900, height = 500, times }) {
  const made = fakePage(t);
  let now = 0;
  t.mock.method(performance, 'now', () => now * 1000);
  const { state } = demo();
  const [, renderer] = board(width, height);
  return times.map((time) => {
    now = time;
    for (const c of made) c.fills.length = 0;
    renderer.draw(state, reduced);
    return [...fogLayer(made, width).fills];
  });
}

test('the fog drifts slowly, and only its clouds move', (t) => {
  const [a, b] = fogFrames(t, { times: [10, 11] });
  assert.equal(a.length, 3, 'the haze and two sets of clouds');
  assert.deepEqual(a[0], b[0], 'the haze, which is what hides things, stays put');
  for (const i of [1, 2]) {
    const tiles = Math.abs(a[i].m[4] - b[i].m[4]) / (60 / 4); // a tile is 60 px, the layer a quarter of that
    assert.ok(tiles > 0.1 && tiles < 1, `${tiles} tiles in a second`);
    assert.equal(a[i].how, 'source-atop', 'clouds colour the fog without making it thicker');
  }
});

test('the fog stands completely still with reduced motion', (t) => {
  const [a, b, c] = fogFrames(t, { reduced: true, times: [10, 11, 500] });
  assert.equal(a.length, 3);
  assert.deepEqual(a, b);
  assert.deepEqual(a, c);
});

test('you see as many tiles far on a narrow board as on a wide one', (t) => {
  const tiles = [[390, 34], [896, 896 / 15]].map(([width, tile]) => {
    const [[haze]] = fogFrames(t, { width, times: [1] });
    return [haze.m[0], haze.m[3]].map((px) => (px / (tile / 4)).toFixed(6));
  });
  assert.deepEqual(tiles[0], tiles[1]);
  assert.ok(Number(tiles[0][0]) >= SIGHT);
});

test('the fog goes over the cached scenery and vehicles, and under everything you have to read', (t) => {
  const made = fakePage(t);
  const { game, state } = demo();
  game.start();
  state.rush = { streak: 5, mult: 2, at: state.clock };
  state.banner = { text: 'Day 6', age: 1 };
  state.fx.push({ type: 'traffic', x: 7.5, y: 23.5, dir: 1, age: 0, life: 0.45 });
  const [canvas, renderer] = board(900);
  renderer.draw(state);

  const at = (found) => {
    const i = canvas.calls.findIndex(found);
    assert.ok(i >= 0, `never drawn: ${found}`);
    return i;
  };
  const image = (c) => c.key === 'drawImage' && c.args[0];
  const fog = fogLayer(made, 900);
  const order = [
    at((c) => image(c) === made[0]), // the scenery
    at((c) => image(c) && image(c) !== made[0] && image(c) !== fog), // a vehicle
    at((c) => image(c) === fog),
    at((c) => c.key === 'stroke' && c.stroke === '#ffdf54'), // the traffic arrow
    at((c) => c.key === 'fillText' && c.args[0] === 'x2'), // the rush
    at((c) => c.key === 'fillText' && c.args[0] === state.banner.text),
  ];
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.ok(canvas.calls.findLastIndex((c) => image(c)) === order[2], 'nothing cached is drawn over the fog');
});

test('a foggy frame reuses the cached scenery, vehicles and clouds', (t) => {
  const made = fakePage(t);
  const { state } = demo();
  const [, renderer] = board(900);
  renderer.draw(state);
  const fog = fogLayer(made, 900);
  const work = () => made.map((c) => (c === fog ? 0 : c.calls.length + c.fills.length));
  const before = work();
  assert.ok(before.length >= 4, 'scenery, a vehicle, the fog and its clouds');
  for (let i = 0; i < 5; i++) renderer.draw(state);
  assert.deepEqual(work(), before);
  assert.equal(fog.calls.filter((c) => c.key === 'createPattern' || c.key === 'createRadialGradient').length, 2);
});

test('a headlight in fog, which is bigger, shows until all of it is off screen', (t) => {
  fakePage(t);
  const { state } = demo();
  for (const lane of state.level.lanes) lane.ents = [];
  const [canvas, renderer] = board(390, 744);
  const tile = 34;
  const edge = 7.5 + 390 / tile / 2; // the student starts in the middle of the view
  const light = edge + 1.1;
  const { len } = KINDS.scooter;
  Object.assign(state.level.lanes[22], { kind: 'scooter', dir: 1, ents: [{ x: light - 0.35 - len, len, phase: 0, look: 0 }] });
  renderer.draw(state);
  const lights = canvas.calls.filter((c) => c.key === 'createRadialGradient' && Math.abs(c.args[0] - light * tile) < 0.01);
  assert.equal(lights.length, 1);
});
