import test from 'node:test';
import assert from 'node:assert/strict';
import { BEATS, TOTAL, HOLD_AT, LEAVE_TO, pose, createSequencer } from '../src/observer/sequence.js';
import { pageFor, placeholder } from '../src/observer/pages.js';

const steps = Array.from({ length: 2001 }, (_, i) => i / 2000);

test('进度的每一刻，机构都在量程以内，而且首尾接得上', () => {
  for (const o of steps) {
    const p = pose(o);
    for (const k of ['fly', 'carriage', 'gate', 'clip', 'latch', 'lift', 'power', 'scan', 'reorg', 'enter', 'inside']) assert.ok(p[k] >= 0 && p[k] <= 1, `${k} ${p[k]} @ ${o}`);
    assert.ok(p.tilt >= 0 && p.tilt <= Math.PI / 2 + 1e-9);
  }
  const a = pose(0), b = pose(1);
  // 开始前：载物台在舱里，闸门关着，片夹平放；结束时：切片在镜下，台面升起，页面已经成形
  assert.deepEqual([a.fly, a.carriage, a.gate, a.lift, a.scan, a.enter], [0, 0, 0, 0, 0, 0]);
  assert.ok(Math.abs(a.tilt - Math.PI / 2) < 1e-9 && Math.abs(b.tilt - Math.PI / 2) < 1e-9);
  assert.deepEqual([b.fly, b.carriage, b.gate, b.lift, b.scan, b.reorg, b.enter, b.clip, b.latch], [1, 0, 0, 1, 1, 1, 1, 1, 1]);
  for (const [a0, b0] of Object.values(BEATS)) assert.ok(a0 >= 0 && b0 <= TOTAL && a0 < b0);
});

test('没有东西从别的东西里穿过去', () => {
  let prevFly = 0, prevTilt = Math.PI / 2;
  for (const o of steps) {
    const p = pose(o), deg = p.tilt * 180 / Math.PI;
    // 小车过闸门的时候（车头在全程的两成处碰到闸门），闸门已经全开
    if (p.carriage > 0.2 && p.carriage < 0.9) assert.ok(p.gate > 0.99, `闸门没开全 @ ${o}`);
    // 片夹只在出了闸门以后才立起来（立着比闸门高），挡块和压条也只在那以后松开
    if (deg < 88) assert.ok(p.carriage > 0.86, `片夹在闸门里就立起来了 @ ${o}`);
    if (p.clip < 0.99 || p.latch < 0.99) assert.ok(p.carriage > 0.86, `夹具在闸门里就松开了 @ ${o}`);
    // 切片进槽之前（走完八成的路时它的前缘到片夹），片夹已经立稳、夹具已经让开
    if (p.fly > 0.8 && p.fly < 1) { assert.ok(deg < 0.5, `切片到了，片夹还没立稳 @ ${o}`); assert.ok(p.clip < 0.01 && p.latch < 0.01, `切片到了，夹具还挡着 @ ${o}`); }
    // 放平之前已经夹住；回舱之前已经放平；升起之前闸门已经落下
    if (p.fly >= 1 && deg > 0.5) assert.ok(p.clip > 0.99 && p.latch > 0.99, `没夹住就放平 @ ${o}`);
    if (p.fly >= 1 && p.carriage < 0.98) assert.ok(deg > 89.5, `没放平就回舱 @ ${o}`);
    if (p.lift > 0.01) assert.ok(p.gate < 0.01 && p.carriage < 0.001, `闸门没关就升台 @ ${o}`);
    if (p.scan > 0) assert.ok(p.lift > 0.99, `没到工作距离就扫描 @ ${o}`);
    // 切片只往前走；它到了以后片夹只往下放
    assert.ok(p.fly >= prevFly - 1e-12); if (p.fly >= 1) assert.ok(p.tilt >= prevTilt - 1e-9);
    prevFly = p.fly; prevTilt = p.fly >= 1 ? p.tilt : 0;
  }
});

test('状态机：连点、乱按都只有一个去向', () => {
  const s = createSequencer({ seconds: 9 });
  assert.equal(s.start(-1), false);
  assert.equal(s.start(3), true); assert.equal(s.start(4), false, '动画中再点不理'); assert.equal(s.slice, 3);
  assert.equal(s.back(), true); assert.equal(s.state, 'idle', '途中取消回到切片');
  // 页面没好：停在等待点，不往下走；好了以后接着走完
  s.start(2); let ev = null;
  for (let i = 0; i < 2000; i++) ev = s.tick(1 / 60, false);
  assert.equal(s.state, 'held'); assert.ok(Math.abs(s.o - HOLD_AT) < 1e-9); assert.equal(ev, null);
  for (let i = 0; i < 2000 && s.state !== 'page'; i++) ev = s.tick(1 / 60, true);
  assert.equal(s.state, 'page'); assert.equal(s.o, 1); assert.equal(ev, 'arrived');
  assert.equal(s.skip(), false, '到了以后没有可跳的'); assert.equal(s.start(1), false);
  // 返回：先退出屏幕，再回到切片
  assert.equal(s.back(), true); assert.equal(s.state, 'leaving'); assert.equal(s.back(), false);
  for (let i = 0; i < 600 && s.state !== 'idle'; i++) ev = s.tick(1 / 60, true);
  assert.equal(ev, 'left'); assert.equal(s.state, 'idle'); assert.equal(s.o, 0); assert.equal(s.slice, -1);
  assert.ok(LEAVE_TO > HOLD_AT && LEAVE_TO < 1);
  // 跳过：页面好了直接到底，没好停在等待点
  s.start(5); assert.equal(s.skip(false), true); assert.equal(s.state, 'held'); assert.equal(s.skip(true), true); assert.equal(s.state, 'page');
  s.reset(); s.seek(4, 0.5); assert.equal(s.state, 'frozen'); assert.equal(s.tick(1, true), null); assert.equal(s.o, 0.5);
  assert.equal(s.resume(), true); assert.equal(s.state, 'running');
});

test('全程的时长跟着设定走', () => {
  for (const seconds of [6, 9, 14]) {
    const s = createSequencer({ seconds }); s.start(0); let t = 0;
    while (s.state !== 'page' && t < 60) { s.tick(1 / 120, true); t += 1 / 120; }
    assert.ok(Math.abs(t - seconds) < 0.05, `${t} ≉ ${seconds}`);
  }
});

test('每一片都有去处', () => {
  for (let no = 1; no <= 8; no++) {
    const page = pageFor(no, 8);
    assert.equal(typeof page?.url, 'string'); assert.ok(page.url.length > 0); assert.equal(typeof page.title, 'string');
  }
  assert.match(placeholder(3, 8).url, /n=3&of=8/);
});
