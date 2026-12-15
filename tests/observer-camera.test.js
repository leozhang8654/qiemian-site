import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeScreen } from '../src/stage/observer-screen.js';
import { observationShots } from '../src/stage/observer.js';
import { observationPath } from '../src/observer/camera.js';
import { TOTAL, CRUISE_SECONDS } from '../src/observer/sequence.js';

// 大场面里镜头转得快、来回摆，人会晕。这里把「不晕」写成数字：
// 转得不快、起停不顿、左右只来回一次，近处的构件不扫过镜头。
// 现在由滚动带着走，快慢在手上，所以按不紧不慢地滚（CRUISE）来量。
const D = 180 / Math.PI, N = 2400;
const meta = JSON.parse(readFileSync(new URL('../public/models/observer.json', import.meta.url)));
// 第 1、5、8 片抽出来以后的取景（显微镜的坐标；选片的镜头在 world.js）
const STARTS = [[-3554, 264, -1419, -3811, 204, 36, 30], [-3676, 322, -1909, -3933, 262, -454, 30], [-3836, 285, -2277, -4093, 225, -822, 30]];
const SIZES = [[1920, 1080], [1024, 1024], [390, 844], [3440, 1440]];

const look = (v) => { const d = [v[3] - v[0], v[4] - v[1], v[5] - v[2]], l = Math.hypot(...d); return d.map((x) => x / l); };
const turn = (a, b) => Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])) * D;

function eachPath(fn) {
  const screen = makeScreen(null, { meta, sky: {} });
  for (const [w, h] of SIZES) {
    screen.setAspect(w / h);
    const end = screen.endView();
    for (const from of STARTS) {
      const keys = [{ t: 0, v: from }, ...observationShots(w / h, end).map(([s, p, q, f]) => ({ t: s / TOTAL, v: [...p, ...q, f] })),
        { t: 1, v: [...end.pos.toArray(), ...end.look.toArray(), end.fov] }];
      fn(observationPath(keys), keys, `${w}×${h}`);
    }
  }
  screen.dispose();
}
// 一条曲线来回几次：越过 slack 度才算一次，忽略细小的起伏
function reversals(values, slack) {
  let dir = 0, edge = values[0], n = 0;
  for (const v of values) {
    if ((v - edge) * dir > 0 || (!dir && Math.abs(v - edge) > slack)) { dir ||= Math.sign(v - edge); edge = v; }
    else if (dir && Math.abs(v - edge) > slack) { dir = -dir; edge = v; n++; }
  }
  return n;
}

test('不紧不慢地滚：转得稳，起停柔和', () => {
  const dt = CRUISE_SECONDS / N;
  eachPath((path, _, name) => {
    let prev = look(path(0)), speed = 0;
    for (let i = 1; i <= N; i++) {
      const now = look(path(i / N)), w = turn(prev, now) / dt;
      assert.ok(w < 15, `${name}：第 ${(i * dt).toFixed(1)} 秒转速 ${w.toFixed(1)}°/s`);
      assert.ok(Math.abs(w - speed) / dt < 40, `${name}：第 ${(i * dt).toFixed(1)} 秒起停太急`);
      prev = now; speed = w;
    }
    assert.ok(speed < .5, `${name}：到页面时还没停稳`);
  });
});

test('观察段不来回摆：左右只回头一次，上下只点一次头', () => {
  eachPath((path, _, name) => {
    const yaw = [], pitch = [];
    for (let i = 0; i <= N; i++) { const d = look(path(i / N)); yaw.push(Math.atan2(d[0], d[2]) * D); pitch.push(Math.asin(d[1]) * D); }
    assert.ok(reversals(yaw, 2.5) <= 1, `${name}：左右来回 ${reversals(yaw, 2.5)} 次`);
    assert.ok(reversals(pitch, 2.5) <= 2, `${name}：上下来回 ${reversals(pitch, 2.5)} 次`);
  });
});

test('镜头离前景支架和闸门灯柱足够远，首尾和机位一个不差', () => {
  eachPath((path, keys, name) => {
    for (let i = 0; i <= N; i++) {
      const v = path(i / N), d = look(v);
      assert.ok(v.every(Number.isFinite) && v[6] > 0 && v[6] < 110);
      // 支架在 (-3300, -2500)：贴着画面右边以外，不许横穿到中间来
      const x = -3300 - v[0], z = -2500 - v[2], far = Math.hypot(x, z), side = Math.acos((x * d[0] + z * d[2]) / (far * Math.hypot(d[0], d[2]))) * D;
      assert.ok(far > 1300 || side > 30, `${name}：支架从镜头前扫过 @ ${(i / N * TOTAL).toFixed(2)}`);
      // 闸门的灯柱在 x = -806、z = -522 一线
      assert.ok(Math.hypot(-806 - v[0], -522 - v[2]) > 1500, `${name}：离闸门太近 @ ${(i / N * TOTAL).toFixed(2)}`);
    }
    for (const { t, v } of keys) path(t).forEach((x, k) => assert.ok(Math.abs(x - v[k]) < 1e-6));
  });
});
