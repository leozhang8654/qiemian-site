import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PerspectiveCamera } from 'three';
import { makeScreen } from '../src/stage/observer-screen.js';
import { observationShots } from '../src/stage/observer.js';
import { BEATS, TOTAL, FIRST_PASS, scanLine, HOLD_AT, LEAVE_TO, pose, createSequencer } from '../src/observer/sequence.js';
import { follow } from '../src/stage/timeline.js';
import { pageFor, placeholder } from '../src/observer/pages.js';
import { view, zoomRange, clipPath, outline, R_MIN, R_MAX } from '../src/observer/aperture.js';

const steps = Array.from({ length: 2001 }, (_, i) => i / 2000);

test('进度的每一刻，机构都在量程以内，而且首尾接得上', () => {
  for (const o of steps) {
    const p = pose(o);
    for (const k of ['pickup', 'open', 'focus', 'east', 'south', 'line', 'fly', 'carriage', 'gate', 'clip', 'latch', 'lift', 'power', 'scan', 'zoom', 'lumen', 'enter', 'inside']) assert.ok(p[k] >= 0 && p[k] <= 1, `${k} ${p[k]} @ ${o}`);
    assert.ok(p.tilt >= 0 && p.tilt <= Math.PI / 2 + 1e-9);
  }
  const a = pose(0), b = pose(1);
  // 开始前：载物台在舱里，闸门关着，片夹平放；结束时：切片在镜下，台面升起，页面已经成形
  assert.deepEqual([a.fly, a.carriage, a.gate, a.lift, a.scan, a.enter], [0, 0, 0, 0, 0, 0]);
  assert.ok(Math.abs(a.tilt - Math.PI / 2) < 1e-9 && Math.abs(b.tilt - Math.PI / 2) < 1e-9);
  assert.deepEqual([b.fly, b.carriage, b.gate, b.lift, b.scan, b.zoom, b.enter, b.clip, b.latch], [1, 0, 0, 1, 1, 1, 1, 1, 1]);
  for (const [a0, b0] of Object.values(BEATS)) assert.ok(a0 >= 0 && b0 <= TOTAL && a0 < b0);
});

test('片夹、移载车和工作台按顺序接片、回舱、升台', () => {
  let prevFly = 0, prevTilt = Math.PI / 2;
  for (const o of steps) {
    const p = pose(o), deg = p.tilt * 180 / Math.PI;
    // 片夹只在出了闸门以后才立起来（立着比闸门高），挡块和压条也只在那以后松开
    if (deg < 88) assert.ok(p.carriage > 0.86, `片夹在闸门里就立起来了 @ ${o}`);
    if (p.clip < 0.99 || p.latch < 0.99) assert.ok(p.carriage > 0.86, `夹具在闸门里就松开了 @ ${o}`);
    // 切片进槽之前（走完八成的路时它的前缘到片夹），片夹已经立稳、夹具已经让开
    if (p.fly > 0.8 && p.fly < 1) { assert.ok(deg < 0.5, `切片到了，片夹还没立稳 @ ${o}`); assert.ok(p.clip < 0.01 && p.latch < 0.01, `切片到了，夹具还挡着 @ ${o}`); }
    // 放平之前已经夹住；回舱之前已经放平；升起之前闸门已经合拢
    if (p.fly >= 1 && deg > 0.5) assert.ok(p.clip > 0.99 && p.latch > 0.99, `没夹住就放平 @ ${o}`);
    if (p.fly >= 1 && p.carriage < 0.98) assert.ok(deg > 89.5, `没放平就回舱 @ ${o}`);
    if (p.lift > 0.01) assert.ok(p.gate < 0.01 && p.carriage < 0.001, `闸门没关就升台 @ ${o}`);
    if (p.scan > 0) assert.ok(p.lift > 0.99, `没到工作距离就扫描 @ ${o}`);
    // 切片只往前走；它到了以后片夹只往下放
    assert.ok(p.fly >= prevFly - 1e-12); if (p.fly >= 1) assert.ok(p.tilt >= prevTilt - 1e-9);
    prevFly = p.fly; prevTilt = p.fly >= 1 ? p.tilt : 0;
  }
});

const run = (s, n, ready = true, dt = 1 / 60) => { let ev = null; for (let i = 0; i < n; i++) ev = s.tick(dt, ready) || ev; return ev; };
test('状态机：连点、乱滚都只有一个去向', () => {
  const s = createSequencer();
  assert.equal(s.scrub(.5), false, '没开始时滚动不算数');
  assert.equal(s.start(-1), false);
  assert.equal(s.start(3), true); assert.equal(s.start(4), false, '动画中再点不理'); assert.equal(s.slice, 3);
  assert.equal(s.scrub(NaN), false);
  assert.equal(s.back(), true); assert.equal(s.state, 'idle', '途中取消回到切片');
  // 页面没好：滚到底也停在等待点；往回滚照样退得回来；好了以后接着走完
  s.start(2); s.scrub(1); assert.equal(run(s, 2000, false), null);
  assert.equal(s.state, 'held'); assert.ok(Math.abs(s.o - HOLD_AT) < 1e-9);
  s.scrub(.3); run(s, 2000, false); assert.equal(s.state, 'running'); assert.ok(Math.abs(s.o - .3) < 1e-9);
  s.scrub(1); assert.equal(run(s, 2000), 'arrived'); assert.equal(s.state, 'page'); assert.equal(s.o, 1);
  assert.equal(s.skip(), false, '到了以后没有可跳的'); assert.equal(s.start(1), false);
  // 在页面顶上往回滚：退回画面里，再滚到底又进屏
  s.scrub(.9); run(s, 1); assert.equal(s.state, 'running'); assert.ok(s.o < 1);
  s.scrub(1); assert.equal(run(s, 2000), 'arrived');
  // 「返回切面」：退出屏幕，途中滚动不算数
  assert.equal(s.back(), true); assert.equal(s.state, 'leaving'); assert.equal(s.back(), false); assert.equal(s.scrub(.2), false);
  assert.equal(run(s, 600), 'left'); assert.equal(s.state, 'idle'); assert.equal(s.o, 0); assert.equal(s.slice, -1);
  assert.ok(LEAVE_TO > HOLD_AT && LEAVE_TO < 1);
  // 跳过：页面好了直接到底，没好停在等待点
  s.start(5); assert.equal(s.skip(false), true); assert.equal(s.state, 'held'); assert.equal(s.skip(true), true); assert.equal(s.state, 'page');
  // Direct 落到某一刻：手不动就一直停在那里，页面没好也不会被拉回等待点
  for (const o of [.5, .95]) { s.reset(); s.seek(4, o); run(s, 300, false); assert.equal(s.o, o); }
});

test('滚动就是进度：停手就停，往回滚到头切片回到手边', () => {
  const s = createSequencer(); s.start(1);
  for (const to of [.2, .62, .41, .8, .05]) {
    const from = s.o; s.scrub(to); let prev = from;
    for (let i = 0; i < 1200; i++) { s.tick(1 / 60); assert.ok((s.o - prev) * Math.sign(to - from) >= -1e-12 && Math.abs(s.o - to) <= Math.abs(from - to) + 1e-12, '冲过头或者倒走'); prev = s.o; }
    assert.equal(s.o, to); s.tick(1 / 60); assert.equal(s.o, to);
  }
  s.scrub(0); assert.equal(run(s, 2000), 'home'); assert.equal(s.state, 'idle');
});

test('滚动不限速，和主时间轴走得一模一样；只有自己飞回来时按设定的快慢走', () => {
  for (const hz of [30, 60, 144]) {
    const s = createSequencer({ lag: .2 }); s.start(0); s.scrub(1);
    let x = 0, v = 0, t = 0;
    while (s.state !== 'page' && t < 60) { s.tick(1 / hz); [x, v] = follow(x, v, 1, .2, 1 / hz); t += 1 / hz; if (s.state !== 'page') assert.ok(Math.abs(s.o - x) < 1e-9); }
    assert.ok(t < 1.6, `${hz}Hz：${t}`);
    s.scrub(0); s.pace = 3; let n = 0; while (s.state !== 'idle' && n < 60) { s.tick(1 / hz); n += 1 / hz; }
    assert.ok(n > 2.9 && n < 4.5, `${hz}Hz：${n}`);
  }
});

test('每一片都有去处', () => {
  for (let no = 1; no <= 8; no++) {
    const page = pageFor(no, 8);
    assert.equal(typeof page?.url, 'string'); assert.ok(page.url.length > 0); assert.equal(typeof page.title, 'string');
  }
  assert.match(placeholder(3, 8).url, /n=3&of=8/);
});

const asset = (name) => readFileSync(new URL('../public/models/observer.' + name, import.meta.url));
const meta = JSON.parse(asset('json'));

test('实际 GLB 的驱动部件与尺寸表相符，双扇门在往返时都让开车轮', () => {
  const file = asset('glb');
  assert.equal(file.toString('ascii', 0, 4), 'glTF');
  assert.equal(file.readUInt32LE(8), file.length);
  const { meshes, accessors } = JSON.parse(file.toString('utf8', 20, 20 + file.readUInt32LE(12)));
  assert.deepEqual(meshes.map(m => m.name).sort(), Object.keys(meta.tris).sort());
  const bounds = {};
  for (const { name, primitives } of meshes) {
    let tris = 0;
    const min = [Infinity, Infinity, Infinity], max = min.map(v => -v);
    for (const { indices, attributes } of primitives) {
      const pos = accessors[attributes.POSITION];
      assert.equal(accessors[attributes.COLOR_0].count, pos.count);
      assert.equal(accessors[attributes.NORMAL].count, pos.count);
      tris += accessors[indices].count / 3;
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], pos.min[k]);
        max[k] = Math.max(max[k], pos.max[k]);
      }
    }
    assert.equal(tris, meta.tris[name]);
    bounds[name] = { min, max };
  }
  const { carriage, gateN, gateS } = bounds;
  const crossings = new Set();
  for (const o of steps) {
    const p = pose(o), x = -meta.travel * p.carriage;
    if (carriage.max[0] + x < gateN.min[0] || carriage.min[0] + x > gateN.max[0]) continue;
    crossings.add(p.fly === 1 ? 'in' : 'out');
    const offset = meta.chamber.gateTravel * p.gate;
    assert.ok(gateN.max[2] - offset < carriage.min[2] && gateS.min[2] + offset > carriage.max[2], '车轮与门扇重叠 @ ' + o);
    assert.ok(Math.abs(p.tilt - Math.PI / 2) < .001, '过闸时片夹未放平 @ ' + o);
  }
  assert.equal(crossings.size, 2);
});

test('屏蔽罩先分开，两个探测头依次进给，扫描线在返程处连续', () => {
  const nearOne = v => Math.abs(v - 1) < 1e-9;
  let prev = 0;
  for (const o of steps) {
    const p = pose(o);
    if (p.focus > 0) assert.ok(nearOne(p.open) && p.gate === 0);
    if (p.south > 0) assert.ok(p.east > 0);
    if (p.scan > 0) assert.ok([p.focus, p.open, p.east, p.south, p.lift].every(nearOne));
    if (p.enter > 0) assert.equal(p.scan, 1);
    assert.ok(Math.abs(p.line - prev) < .01);
    prev = p.line;
  }
  assert.deepEqual([0, FIRST_PASS, 1].map(scanLine), [0, 1, 0]);
  assert.ok(scanLine(FIRST_PASS - .00001) > .9999 && scanLine(FIRST_PASS + .00001) > .9999);
});

test('横屏、竖屏和超宽屏的相机轨迹按时序排列，终点四角与网页误差小于 1/3 像素', () => {
  const screen = makeScreen(null, { meta, sky: {} });
  for (const [w, h] of [[1920, 1080], [390, 844], [1024, 1024], [3440, 1440]]) {
    screen.setAspect(w / h);
    const end = screen.endView(), camera = new PerspectiveCamera(end.fov, w / h, 1, 16000);
    let last = 0;
    for (const [sec, pos, look, fov] of observationShots(w / h, end)) {
      assert.ok(sec > last && sec < TOTAL && fov > 0 && fov < 110);
      assert.ok([...pos, ...look].every(Number.isFinite));
      last = sec;
    }
    camera.position.copy(end.pos); camera.lookAt(end.look); camera.updateMatrixWorld();
    screen.corners().forEach((point, k) => {
      const { x, y, z } = point.project(camera);
      const dx = x - (k === 1 || k === 2 ? 1 : -1), dy = y - (k < 2 ? 1 : -1);
      assert.ok(z > -1 && z < 1 && Math.hypot(dx * w / 2, dy * h / 2) < 1 / 3);
    });
  }
  screen.dispose();
});

test('屏幕上的图像只放大、不缩回，速度均匀；下一页开始露出来时，扫描已经完成', () => {
  let prev = 0, top = 0; const speeds = [];
  for (const o of steps) {
    const p = pose(o);
    assert.ok(p.zoom >= prev, `缩回去了 @ ${o}`); if (p.zoom > .16 && p.zoom < 1) speeds.push(p.zoom - prev);
    if (p.zoom > 0) assert.ok(p.line > 0 || p.scan === 1); if (p.lumen > 0) assert.equal(p.scan, 1);
    prev = p.zoom; top = Math.max(top, p.lumen);
  }
  assert.equal(prev, 1); assert.equal(top, 1);
  const mid = speeds.slice(2, -2); assert.ok(Math.max(...mid) / Math.min(...mid) < 1.01, '中途快慢不匀');
});

test('核打开：横屏、竖屏、超宽屏里，洞里始终是页面，最后盖住整页', () => {
  for (let i = 0; i < 720; i++) { const r = outline(i / 720 * Math.PI * 2); assert.ok(r >= R_MIN - 1e-9 && r <= R_MAX + 1e-9); }
  const screenAspect = 1.85;
  for (const [W, H] of [[1920, 1080], [390, 844], [1024, 1024], [3440, 1440]]) {
    const a = W / H, page = { a, k: a >= screenAspect ? screenAspect / a : 1 }, cfg = { range: zoomRange(screenAspect, page), focus: [.41, .63], page, depth: .62 };
    let last = 0;
    for (const o of steps) {
      const v = view(pose(o), cfg);
      assert.ok(v.hole >= last - 1e-12, '洞缩小了'); last = v.hole;
      assert.ok(v.scale <= 1 && v.scale >= .62 - 1e-9);
      // 洞还没大过页面的短边以前，看不见页面的边
      const half = Math.min(a, 1) / 2 * page.k, far = v.hole * R_MAX + Math.hypot(...v.at);
      if (v.hole > .001 && v.hole * R_MAX < half) assert.ok(half * v.scale >= far - .012, `${W}×${H}：洞里露出了页面的边 @ ${o}`);
      if (v.hole > .02) assert.ok(Math.hypot(...v.at) < .006, `${W}×${H}：洞不在正中 @ ${o}`);
    }
    const end = view(pose(1), cfg); assert.equal(end.scale, 1); assert.equal(clipPath(end, page, W, H), '', `${W}×${H}：到位时还裁着`);
    assert.match(clipPath(view(pose(.85), cfg), page, W, H), /^polygon\(/);
  }
});
