import test from 'node:test';
import assert from 'node:assert/strict';
import { BoxGeometry, BufferGeometry, Float32BufferAttribute } from 'three';
import { assignDetail, CITY_TRACK } from '../src/stage/city-lod.js';
import { CUT, PACE, SLICE_PACE, SCROLL_LEN, SEG, scrollOf, setPace, storyOf } from '../src/stage/timeline.js';
import { bindContours, FLIGHT } from '../src/stage/contours.js';

function close(actual, expected, tolerance = 1e-10) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} ≉ ${expected}`);
}

test('相同半径的楼优先精修镜头沿线，Direct 反向取景时优先级随之对调', () => {
  const turn = ([x, y, z]) => [-x, y, -z];
  const cams = CITY_TRACK.map(([t, eye, look, fov]) => [t, turn(eye), turn(look), fov]);
  for (const low of [false, true]) {
    const jobs = [1, -1].map(s => ({
      x: 900*s, z: -700*s, r: Math.hypot(900, 700), w: 40, d: 40, h: 236,
    }));
    for (const i of [0, 1]) {
      assignDetail(jobs, low, { cams: i ? cams : [] });
      assert.ok(jobs[i].score > jobs[1-i].score);
      assert.equal(jobs[i].lod, 0);
      assert.ok(jobs[1-i].lod > 0);
    }
  }
});

test('调整节奏后，正滚与倒滚在分段边界及其两侧均可精确反算', t => {
  const initial = PACE.map(row => [...row]);
  t.after(() => setPace(initial[3][2], initial[2][2], initial[4][2], initial[0][2]));
  const samples = Array.from({ length: 501 }, (_, i) => i/500);
  const openAt = SEG.slice[0] + CUT*(SEG.slice[1]-SEG.slice[0]);
  const edges = [openAt, ...Object.values(SEG).flat()].flatMap(x => [x-1e-7, x, x+1e-7]);
  const times = [...new Set([...samples, ...edges])].filter(x => x >= 0 && x <= 1).sort((a,b) => a-b);
  for (const [glass, morph, spread] of [[SLICE_PACE.glass,1.65,SLICE_PACE.spread], [1,1,1], [4,1.65,2.2], [.8,2.5,4], [8,.75,1.3]]) {
    setPace(glass, morph, spread, morph+.2);
    const rate = (a, b) => (scrollOf(b)-scrollOf(a))*SCROLL_LEN/(b-a);
    close(rate(...SEG.exit), morph+.2);
    close(rate(...SEG.morph), morph);
    close(rate(SEG.slice[0], openAt), glass);
    close(rate(openAt, SEG.slice[1]), spread);
    close(rate(...SEG.room), 1);
    let previous = -1;
    for (const time of times) {
      const scroll = scrollOf(time);
      assert.ok(scroll > previous);
      close(storyOf(scroll), time);
      previous = scroll;
    }
    previous = 2;
    for (const scroll of [...samples].reverse()) {
      const time = storyOf(scroll);
      assert.ok(time < previous);
      close(scrollOf(time), scroll);
      previous = time;
    }
    for (const f of [storyOf, scrollOf]) {
      close(f(-.01), 0);
      close(f(1.01), 1);
    }
  }
});

// 先放远楼，后放近楼，确保落点按起飞次序分配，不依赖 mesh 的遍历顺序。
function sourceLines(n, rank, id) {
  const geometry = new BufferGeometry();
  const positions = [], keys = [];
  for (let i = 0; i < n; i++) {
    positions.push(100, i, 0, 100, i + 2*rank, 5);
    keys.push(rank, id, rank, id);
  }
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('aB', new Float32BufferAttribute(keys, 2));
  return { geometry };
}

// 这个封闭盒在默认层距下需 80 条边。分别覆盖额外细分和预算不足时自动增大层距。
for (const n of [218, 48]) test(`城市 ${n} 条边全部落在闭合等高线上，实体由下而上显现`, () => {
  const lineMeshes = [sourceLines(n/2, 1, 2), sourceLines(n/2, 0, 1)];
  const routes = new Map([[1, { angle: -.5 }], [2, { angle: .5 }]]);
  const city = { stats: () => ({ lines: n }), routes, lineMeshes };
  const geo = new BoxGeometry(2, 2, 1).translate(0, 1, 0);
  geo.computeBoundingBox();
  const K = 21, origin = { x: 8, z: -3 };
  const reveal = bindContours(city, { geo, boxAll: geo.boundingBox }, K, Math.PI/2, origin);
  const perimeters = new Map(), degree = new Map(), levels = [[], []];
  for (const { geometry } of lineMeshes) {
    const { position, aTravel, aLanding, aB } = geometry.attributes;
    assert.equal(aLanding.count, position.count);
    assert.equal(aTravel.count, position.count);
    for (let i = 0; i < position.count; i += 2) {
      const rank = aB.getX(i), y = aLanding.getY(i);
      assert.ok(y > 0 && y < 2*K);
      assert.equal(aLanding.getY(i+1), y);
      levels[rank].push(y);
      for (const j of [i, i+1]) {
        close(aTravel.getX(j), routes.get(aB.getY(i)).angle);
        close(aTravel.getY(j), rank); // 远楼为竖边，近楼为横边
        close(aTravel.getZ(j), (position.getY(i)+position.getY(i+1))/2);
        const x = (aLanding.getX(j)-origin.x)/(K/2), z = (aLanding.getZ(j)-origin.z)/K;
        close(Math.max(Math.abs(x), Math.abs(z)), 1, 1e-5);
        const key = [Math.round(x*1e5), y, Math.round(z*1e5)].join(',');
        degree.set(key, (degree.get(key) ?? 0) + 1);
      }
      const length = Math.hypot(aLanding.getX(i)-aLanding.getX(i+1), aLanding.getZ(i)-aLanding.getZ(i+1));
      assert.ok(length > 0);
      perimeters.set(y, (perimeters.get(y) ?? 0) + length);
    }
  }
  assert.equal(levels[0].length + levels[1].length, n);
  assert.ok(Math.max(...levels[0]) <= Math.min(...levels[1]));
  assert.ok(perimeters.size > 1);
  for (const count of degree.values()) assert.equal(count, 2); // 闭环没有孤立端点或分叉
  for (const length of perimeters.values()) close(length, 6*K, 1e-4);
  assert.ok(reveal(0) < 0);
  close(reveal(FLIGHT), reveal(0));
  assert.ok(reveal(1) > 2*K);
  for (let i = 1; i <= 500; i++) assert.ok(reveal(i/500) >= reveal((i-1)/500));
});
