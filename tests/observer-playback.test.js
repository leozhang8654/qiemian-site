import test from 'node:test';
import assert from 'node:assert/strict';
import { createSequencer, HOLD_AT, LEAVE_TO } from '../src/observer/sequence.js';
import { follow } from '../src/stage/timeline.js';

// 进度跟着滚动走，跟多快按真实时间算。这组回归只盯着帧间隔：掉帧、抖动、高刷新率下都走到同一个地方，不倒走。
// 状态机的单一去向在 observer.test.js 里已经验过，这里不重复。
const JITTER = [1 / 60, 1 / 30, 1 / 144, 1 / 90, 1 / 50, 1 / 240, 1 / 45];   // 刻意不均匀，但写死，回归才可复现
function drive(s, dts, seconds, pageReady = true) {
  const trail = [s.o]; let ev = null;
  for (let i = 0, t = 0; t < seconds && s.state !== 'idle'; i++) { const dt = dts[i % dts.length]; ev = s.tick(dt, pageReady) || ev; t += dt; trail.push(s.o); }
  return { trail, ev };
}

test('不同刷新率下，滚一下之后同一时刻走到差不多同一个地方', () => {
  const after = (hz) => { const s = createSequencer(); s.start(0); s.scrub(.3); drive(s, [1 / hz], 1); return s.o; };
  const want = after(60);
  for (const hz of [30, 50, 90, 120, 144, 240]) assert.ok(Math.abs(after(hz) - want) < .006, `${hz}Hz：${after(hz)} ≉ ${want}`);
});

test('等待页面时帧间隔抖动：停在 HOLD_AT，好了接着走完，全程不倒退', () => {
  const s = createSequencer(); s.start(5); s.scrub(1);
  const waited = drive(s, JITTER, 12, false);
  assert.equal(s.state, 'held'); assert.ok(Math.abs(s.o - HOLD_AT) < 1e-9);
  const resumed = drive(s, JITTER, 6);
  assert.equal(resumed.ev, 'arrived'); assert.equal(s.o, 1);
  const full = [...waited.trail, ...resumed.trail];
  for (let i = 1; i < full.length; i++) assert.ok(full[i] >= full[i - 1] - 1e-12, `倒走 @ ${i}`);
});

test('按「返回切面」退场：抖动的帧间隔下只往回走到 LEAVE_TO', () => {
  const s = createSequencer(); s.start(3); s.skip(true); s.back();
  const { trail, ev } = drive(s, JITTER, 5);
  assert.equal(ev, 'left'); assert.equal(s.state, 'idle'); assert.equal(s.o, 0);
  for (let i = 1; i < trail.length - 1; i++) {
    assert.ok(trail[i] <= trail[i - 1] + 1e-12, `退场时往回跳 @ ${i}`);
    assert.ok(trail[i] >= LEAVE_TO - 1e-9, `退场冲过了 LEAVE_TO @ ${i}`);
  }
});

test('滚动的缓动：起步和停下没有速度突变，不冲过头，和刷新率无关', () => {
  const go = (hz, goals) => { let x = 0, v = 0, peak = 0; const dt = 1 / hz, trail = [];
    for (const g of goals) for (let i = 0; i < hz * .5; i++) { const u = v; [x, v] = follow(x, v, g, .2, dt); peak = Math.max(peak, Math.abs(v - u)); trail.push(x); assert.ok(x <= Math.max(...goals) + 1e-9 && x >= -1e-9, '冲过头'); }
    return { x, v, peak, trail }; };
  const a = go(60, [1, 1, 1, 1]);
  assert.ok(Math.abs(a.x - 1) < 1e-4 && Math.abs(a.v) < 1e-2);
  assert.ok(a.peak < 1.8, `一帧里速度变了 ${a.peak}`);               // 一阶的缓动第一帧就跳到 5 以上
  for (const hz of [30, 120, 144]) assert.ok(Math.abs(go(hz, [.4, .9, .2]).x - go(60, [.4, .9, .2]).x) < 1e-6, `${hz}Hz`);
  // 最快速度
  let x = 0, v = 0; for (let i = 0; i < 60; i++) { const p = x; [x, v] = follow(x, v, 10, .2, 1 / 60, .5); assert.ok((x - p) * 60 < .5 + 1e-6); }
});
