// 夜里的大都市。房间在城市正中那座塔的顶上，是整座城市的最高点；之后扫描波从房间向外，把城市还原成数据。
//
// 规划：
//   · 不是网格。城市从中心向外放射—环形生长：七条略带弯曲的放射大道从塔下的广场出发，五圈不规则的环路套着它；
//     往外，放射大道之间再分出次一级的大道。大道和环路把城市切成几十片街区，每一片有自己的朝向、街区尺度和密度，
//     有几片是公园。所以从空中看是一张有中心、有方向、疏密不匀的城市肌理，而不是一块均匀的棋盘。
//   · 天际线是一个平缓的穹顶：中心高、向外渐低，楼与楼之间只有小幅起伏。没有超高层，没有任何一栋楼像柱子一样戳出来。
//     唯一高出天际线的是「家」塔——房间就在它的顶上。
//   · 没有江、湖、桥；没有发光的塔冠、光带、光柱。楼靠体量、立面和屋顶被认出来，光只来自窗、街道和车。
//   · 城市边缘以外是一片伸到地平线的灯海（citymat.js）。
// 精度三层：近处（立面真实凹凸、雨棚、设备）、中景（体块退台 + 平面立面）、远景（体块与轮廓）
import * as THREE from 'three';
import { assignDetail } from './city-lod.js';
import { FLIGHT } from './contours.js';
import { GB, MAT, TYPES, shp, rng, style, tier, edges } from './citygeo.js';
import { landmarks, buildHome } from './architecture.js';
import { makeCityMaterials } from './citymat.js';
import { planStreets, buildStreets } from './streets.js';

// 房间：在「家」塔顶上，地板的高度和室内净尺寸（米）。room.js 用同一份
export const HOME = { x: 0, z: 0, floorY: 400, w: 12.8, d: 9.8, h: 3.5 };
const TAU = Math.PI * 2;

// ---------- 几种高层的楼型（普通楼型在 citygeo.js）。都不发光：轮廓靠退台、斜顶、设备层 ----------
// 渐收的八角塔：越往上越细，每段转一点，顶上一圈金属格栅
TYPES.taper = (g, ctx, w, d, h) => {
  const st = style('curtain'), n = 7, r0 = Math.min(w, d) * 0.56;
  let y = 0;
  for (let i = 0; i < n; i++) { const y1 = h * (i + 1) / n; tier(g, ctx, shp.ngon(r0 * (1 - 0.3 * Math.pow(i / (n - 1), 1.6)), 8, 0.39 + i * 0.06), y, y1, st, { base: i === 0 ? { h: 7 } : null, parapet: 0 }); y = y1; }
  tier(g, ctx, shp.ngon(r0 * 0.5, 8, 0.39 + n * 0.06), y, y + 5, style('louver'), { parapet: 0 });
  return y + 5;
};
// 束筒：四只方筒高低错落
TYPES.tube = (g, ctx, w, d, h) => {
  const st = style('grid', { clad: MAT.DARK }), hw = w / 2, hd = d / 2, hs = [1, 0.88, 0.78, 0.68];
  [[-1, -1], [1, 1], [1, -1], [-1, 1]].forEach(([a, b], i) => tier(g, ctx, shp.rect(hw - 0.6, hd - 0.6, a * hw / 2, b * hd / 2), 0, h * hs[i], st, { base: i === 0 ? { h: 8 } : null, parapet: 1 }));
  return h;
};
// 斜顶：玻璃塔身，顶部一刀斜切
TYPES.wedge = (g, ctx, w, d, h) => {
  const y0 = h * 0.86, x0 = -w / 2, x1 = w / 2, z0 = -d / 2, z1 = d / 2;
  tier(g, ctx, shp.rect(w, d), 0, y0, style('curtain'), { base: { h: 7 }, noRoof: true, parapet: 0 });
  g.quad([x0, y0, z0], [x1, y0, z0], [x1, h, z1], [x0, h, z1], [0, 1, -0.6], MAT.METAL, 0, 0.9);
  g.bay = w / Math.round(w / 1.5); g.fh = (h - y0) / Math.max(1, Math.round((h - y0) / 4)); g.levelY = y0;
  g.quad([x0, y0, z1], [x1, y0, z1], [x1, h, z1], [x0, h, z1], [0, 0, 1], MAT.GLASS, 0, 1, [0, w, w, 0], 2);
  g.tri([x0, y0, z0], [x0, y0, z1], [x0, h, z1], [-1, 0, 0], MAT.METAL, 0, 0.9);
  g.tri([x1, y0, z0], [x1, y0, z1], [x1, h, z1], [1, 0, 0], MAT.METAL, 0, 0.9);
  return h;
};
// 板楼：很薄的一片，半腰开一层空中花园
TYPES.blade = (g, ctx, w, d, h) => {
  const st = style('fins'), dd = Math.max(16, d * 0.46), v0 = h * 0.58, v1 = h * 0.64;
  tier(g, ctx, shp.rect(w, dd), 0, v0, st, { base: { h: 7 }, parapet: 0 });
  for (const s of [-1, 0, 1]) tier(g, ctx, shp.rect(w * 0.12, dd * 0.8, s * w * 0.42, 0), v0, v1, style('solid', { clad: MAT.DARK }), { noRoof: true });
  tier(g, ctx, shp.rect(w, dd), v1, h, st, { parapet: 1, under: true });
  return h;
};
// 退台：三只错开的方盒
TYPES.stepped = (g, ctx, w, d, h) => {
  const st = style(ctx.R() < 0.5 ? 'curtain' : 'ribbon');
  tier(g, ctx, shp.rect(w, d), 0, h * 0.5, st, { base: { h: 7 }, parapet: 1.2 });
  tier(g, ctx, shp.rect(w * 0.78, d * 0.8, w * 0.11, -d * 0.1), h * 0.5, h * 0.8, st, { parapet: 1.2 });
  tier(g, ctx, shp.rect(w * 0.52, d * 0.58, -w * 0.2, d * 0.16), h * 0.8, h, st, { parapet: 1 });
  return h;
};
// 单独编排的楼型也使用同一套几何体、灯光和扫描规则。
Object.assign(TYPES, landmarks);
TYPES.home = (g, ctx) => buildHome(g, ctx, HOME);
const PODIUM = new Set(['office', 'slab', 'hsbc', 'wedge', 'taper']);

// gen：规划参数（Direct 的「城市的规划」）。hmax 除了「家」塔以外最高的楼（米）；dome 市中心隆起的高度（倍数）；park 一片街区是公园的机会
export function buildCity({ low = false, msaa = true, pixelRatio = 1, pointBudget = 400000, onProgress = () => {}, gen = {} }) {
  const R = rng(20261212), rnd = (a, b) => a + R() * (b - a);
  const group = new THREE.Group();
  const RMAX = low ? 2400 : 3400, MID = low ? 800 : 1200, LMR = RMAX + 300;
  const U = {
    uTime: { value: 0 }, uScan: { value: -1e5 }, uBand: { value: 300 }, uRmax: { value: RMAX }, uOrigin: { value: new THREE.Vector2(HOME.x, HOME.z) },
    uVis: { value: 1 }, uLights: { value: 1 }, uLine: { value: 1 }, uCurtain: { value: 0 }, uPool: { value: 0 }, uDome: { value: 1 },
    uWin: { value: 1.2 }, uWinAA: { value: 1 }, uStreet: { value: 1 },
    uFogD: { value: 0.00036 }, uFogH: { value: 1 / 700 }, uFogC: { value: new THREE.Color(0.009, 0.014, 0.016) },
    uSkyZen: { value: new THREE.Color(0.002, 0.004, 0.007) }, uSkyHor: { value: new THREE.Color(0.012, 0.019, 0.022) }, uSkyGlow: { value: new THREE.Color(0.03, 0.034, 0.03) },
    uMoon: { value: new THREE.Vector3(0.35, 0.5, -0.79).normalize() },
    uLM: { value: null }, uLMScale: { value: 0.5 / LMR }, uPx: { value: pixelRatio },
  };
  const { mat, lineMat, lampMat, carMat, skyMat, curtainMat } = makeCityMaterials({ U, msaa });
  // 地面单独一份材质（共用 uniforms），往后推得比楼和路多。k = 0 时和楼一样（原来的样子）
  let groundMat = null, groundK = 1;   // 地面可能在第一次 retune 之后才建好：记着最后一次的值
  const setGroundPush = (k = groundK) => { groundK = k; if (!groundMat) return; groundMat.polygonOffsetFactor = 1 + 3*k; groundMat.polygonOffsetUnits = 2 + 30*k; };

  // ---------- 骨架：环路和放射大道 ----------
  const PLAZA_R = 96;
  const RING0 = low ? [PLAZA_R, 360, 800, 1350, 2000, RMAX + 40] : [PLAZA_R, 360, 800, 1350, 2000, 2700, RMAX + 40];
  const NB = RING0.length - 1; // 环带的数目
  // 环路不是正圆：每一圈都有自己的偏心和起伏
  const ringR = (k, th) => (k === 0 || k === NB ? RING0[k] : RING0[k] * (1 + 0.07 * Math.sin(2 * th + k * 1.7) + 0.04 * Math.sin(5 * th + k * 2.9)));
  // 放射大道：从第 from 圈开始往外，方向随半径缓缓摆动
  const radials = [];
  for (let i = 0; i < 7; i++) radials.push({ a0: ((i + rnd(-0.22, 0.22)) / 7) * TAU, amp: rnd(0.05, 0.13) * (R() < 0.5 ? -1 : 1), ph: rnd(0, TAU), from: 0, w: 34 });
  radials.sort((a, b) => a.a0 - b.a0);
  const between = (from, w) => { const base = radials.slice().sort((a, b) => a.a0 - b.a0), add = []; base.forEach((a, i) => { const b = base[(i + 1) % base.length], span = (((b.a0 - a.a0) % TAU) + TAU) % TAU || TAU; add.push({ a0: a.a0 + span * rnd(0.42, 0.58), amp: rnd(0.03, 0.1) * (R() < 0.5 ? -1 : 1), ph: rnd(0, TAU), from, w }); }); radials.push(...add); };
  between(2, 28); between(4, 24);
  const radA = (rd, r) => rd.a0 + rd.amp * Math.sin(r / 900 + rd.ph);
  const wrap = (a) => ((a % TAU) + TAU) % TAU;

  // ---------- 高度场：一个平缓的穹顶，加几处很轻的次中心。没有尖峰 ----------
  const SUB = Array.from({ length: 5 }, () => { const a = rnd(0, TAU), r = rnd(800, 1700); return [Math.cos(a) * r, Math.sin(a) * r, rnd(26, 46), rnd(260, 380)]; });
  const nz2 = (x, z) => Math.sin(x * 0.0041 + 1.3) * Math.cos(z * 0.0037 - 0.7) * 0.5 + Math.sin(x * 0.011 - z * 0.009) * 0.3;
  const DOME = gen.dome ?? 1, PARK = gen.park ?? 0.07;
  const Hf = (x, z) => { const r2 = x * x + z * z; let h = 16 + 132 * DOME * Math.exp(-r2 / (2 * 620 * 620)) + 64 * Math.exp(-r2 / (2 * 2400 * 2400)) + 7 * nz2(x, z); for (const [cx, cz, a, s] of SUB) h += a * Math.exp(-((x - cx) ** 2 + (z - cz) ** 2) / (2 * s * s)); return h; };
  const HMAX = Math.min(gen.hmax ?? 236, HOME.floorY - 60); // 「家」塔以外，任何一栋楼都不超过这个高度（也总比房间低 60 米）

  // ---------- 街区：每一片（两圈环路、两条大道之间）是一张自己朝向的小网格 ----------
  const lots = [], blocks = [], parks = [], infill = [];
  const architecture = gen.architecture ?? 1, roof = gen.roof ?? 1;
  // 窄地块和特殊楼型用自己的随机序列，改屋面细节不应让整条路上的楼换位置。
  const plotR = rng(703231);
  // 地块切分：一个街区按真实城市的方式切成大小不一的地块（街区自己的坐标系，原点在街区中心）
  function cutBlock(bw, bd, ang, ox, oz, dist) {
    const cs = Math.cos(ang), sn = Math.sin(ang), h0 = Hf(ox, oz), far = dist > MID + 500, out = [];
    const row = (z0, dd, minW, maxW) => { let x = -bw / 2; while (x < bw / 2 - 1) { let w = Math.min(rnd(minW, maxW), bw / 2 - x); if (bw / 2 - (x + w) < minW * 0.7) w = bw / 2 - x; out.push([x + w / 2, z0, w, dd]); x += w; } };
    if (far) { if (R() < 0.45) out.push([0, 0, bw, bd]); else { row(-bd / 4, bd / 2, bw * 0.4, bw); row(bd / 4, bd / 2, bw * 0.4, bw); } }
    else if (h0 > 120 && R() < 0.7) { if (R() < 0.45) out.push([0, 0, bw, bd]); else row(0, bd, bw * 0.45, bw * 0.6); }
    else if (h0 > 55) { const k = R(); if (k < 0.18) out.push([0, 0, bw, bd]); else if (k < 0.55) row(0, bd, 24, 52); else { row(-bd / 4, bd / 2, 18, 44); row(bd / 4, bd / 2, 18, 44); } }
    else { row(-bd / 4, bd / 2, 13, 30); row(bd / 4, bd / 2, 13, 30); }
    for (const [lx, lz, w, d] of out) lots.push({ x: ox + lx * cs - lz * sn, z: oz + lx * sn + lz * cs, w, d, ang });
  }
  const BLK = [[60, 42, 13], [76, 50, 14], [90, 56, 14], [104, 62, 15], [122, 70, 16], [142, 82, 16]]; // 每一圈的街区：长、深、街宽
  for (let b = 0; b < NB; b++) {
    const act = radials.filter((rd) => rd.from <= b), rm = (RING0[b] + RING0[b + 1]) / 2;
    act.sort((p, q) => wrap(radA(p, rm)) - wrap(radA(q, rm)));
    act.forEach((ra, i) => {
      const rb = act[(i + 1) % act.length];
      const spanAt = (r) => wrap(radA(rb, r) - radA(ra, r)) || TAU, thc = radA(ra, rm) + spanAt(rm) / 2;
      const isPark = b >= 1 && b <= 4 && R() < PARK;
      const [bw0, bd0, st0] = BLK[Math.min(b, BLK.length - 1)], k = rnd(0.86, 1.18), bw = bw0 * k, bd = bd0 * rnd(0.88, 1.16), st = st0;
      // 大多数街区顺着放射方向（街道要么指向中心、要么绕着它），三成转一个自己的角度
      const ang = thc + Math.PI / 2 + (R() < 0.3 ? rnd(-0.6, 0.6) : rnd(-0.07, 0.07));
      const cs = Math.cos(ang), sn = Math.sin(ang), cx = Math.cos(thc) * rm, cz = Math.sin(thc) * rm;
      // 一个点在不在这一片里（离环路和大道留出半条路宽）
      const inside = (x, z, pad) => {
        const r = Math.hypot(x, z), th = Math.atan2(z, x);
        if (r < ringR(b, th) + 13 + pad || r > ringR(b + 1, th) - 13 - pad) return false;
        const d = wrap(th - radA(ra, r)), sp = spanAt(r);
        return sp < Math.PI && d > (ra.w / 2 + pad) / r && d < sp - (rb.w / 2 + pad) / r;
      };
      if (isPark) { parks.push({ inside, cx, cz, r: rm }); return; }
      const ext = Math.max(RING0[b + 1] - RING0[b], Math.min(1.6, spanAt(RING0[b + 1])) * RING0[b + 1]) * 0.75 + 200, ni = Math.ceil(ext / (bw + st)), nj = Math.ceil(ext / (bd + st));
      const ox = rnd(0, bw), oz = rnd(0, bd);
      for (let p = -ni; p <= ni; p++) for (let q = -nj; q <= nj; q++) {
        const lx = p * (bw + st) + ox, lz = q * (bd + st) + oz, x = cx + lx * cs - lz * sn, z = cz + lx * sn + lz * cs, r = Math.hypot(x, z);
        if (r > RMAX) continue;
        const ok = [[-1, -1], [1, -1], [1, 1], [-1, 1]].every(([a, c]) => inside(x + (a * bw / 2) * cs - (c * bd / 2) * sn, z + (a * bw / 2) * sn + (c * bd / 2) * cs, 0));
        if (!ok) {
          // 沿弧形路口保留可建的小地块，退足路宽及绿化带。老街在写字楼前形成低矮的连续街墙。
          if (r > (low ? 1450 : 2070) || r < RING0[b] * 0.88 - bw || r > RING0[b + 1] * 1.12 + bw) continue;
          const w = bw / 2 - 3, d = bd / 2 - 3;
          for (const a of [-1,1]) for (const c of [-1,1]) {
            const px = x + (a * bw * cs - c * bd * sn) / 4;
            const pz = z + (a * bw * sn + c * bd * cs) / 4;
            if (!inside(px, pz, Math.min(w, d) * 0.5 + 2)) continue;
            const fits = [[-1,-1],[1,-1],[1,1],[-1,1]].every(([sx, sz]) =>
              inside(px + (sx * w * cs - sz * d * sn) / 2, pz + (sx * w * sn + sz * d * cs) / 2, 2));
            if (!fits || plotR() > 0.88) continue;
            const small = { x: px, z: pz, w, d, ang, r: Math.hypot(px,pz), st: 3.8 };
            blocks.push(small); infill.push(small);
          }
          continue;
        }
        if (R() < 0.035) continue; // 偶尔空一块：小广场、停车场
        blocks.push({ x, z, w: bw, d: bd, ang, r, st: st / 2 + 1 });
        cutBlock(bw, bd, ang, x, z, r);
      }
    });
  }

  // ---------- 楼型选择：只按高度和离中心的远近，不分东西南北 ----------
  const W = (o) => { let s = 0; for (const k in o) s += o[k]; let t = R() * s; for (const k in o) { t -= o[k]; if (t <= 0) return k; } return Object.keys(o)[0]; };
  function chooseType(r, w, d, h) {
    const m = Math.min(w, d), outer = r > 1500;
    if (h < 30) return outer ? W({ tokyo: 5, midrise: 3, loft: 2 }) : W({ loft: 3, midrise: 4, tokyo: 2, brutal: 0.6 });
    if (h < 70) return outer ? W({ tokyo: 2, midrise: 3, hkres: 3, office: 1, loft: 1 }) : W({ midrise: 3, loft: 1.5, brutal: 1.2, office: 1.5, deco: 1.2, hkres: 1.5, capsule: m > 20 ? 0.4 : 0 });
    const big = m > 34;
    return W({ office: 2.6, slab: 1.5, deco: 1.4, hkres: outer ? 2.5 : 0.8, stepped: big ? 1.8 : 0, cylinder: m > 30 ? 0.7 : 0, hsbc: big ? 0.6 : 0, twin: w > 60 ? 0.5 : 0,
      wedge: big && h > 110 ? 0.9 : 0, taper: m > 44 && h > 130 ? 0.8 : 0, blade: big && h > 120 ? 0.9 : 0, tube: m > 46 && h > 140 ? 0.7 : 0, prism: big && h > 130 ? 0.6 : 0, brutal: h < 110 ? 0.6 : 0 });
  }

  // ---------- 生成任务 ----------
  const chunks = new Map(), lineChunks = new Map();
  const getChunk = (x, z, lod) => { const k = `${lod}_${Math.floor(x / 500)}_${Math.floor(z / 500)}`; if (!chunks.has(k)) { chunks.set(k, new GB(lod === 0 ? 65536 : 16384)); lineChunks.set(k, { p: [], b: [] }); } return [chunks.get(k), lineChunks.get(k)]; };
  const parts = { p: [], r: [] }, beacons = [];
  const jobs = [{ type: 'home', x: HOME.x, z: HOME.z, w: 78, d: 72, h: HOME.floorY, ang: 0, hero: true, r: 0 }];
  for (const l of lots) {
    const r = Math.hypot(l.x, l.z), inset = rnd(0.4, 2.2), w = l.w - inset * 2, d = l.d - inset * 2; if (w < 7 || d < 7) continue;
    let h = Hf(l.x, l.z) * (R() < 0.16 ? rnd(0.22, 0.5) : rnd(0.5, 1.28)); // 六分之一是矮的：老楼、裙房、空出来的天
    h = Math.max(8, Math.min(h, Math.min(w, d) * 7.5, HMAX));
    let type = chooseType(r, w, d, h);
    if (r < 1530 && h > 73 && Math.min(w, d) > 26) {
      const choice = plotR();
      if (choice < 0.48 * architecture) {
        const angle = Math.atan2(l.z, l.x);
        // 临街住宅成簇，转角处是带弧形退台的公共楼，办公区以贯通的挑空层为标志。
        const residential = Math.sin(angle * 3 + r / 137) > 0.18;
        type = residential ? 'loggia' : h > 118 && choice < 0.285 ? 'exchange' : 'forum';
      }
    }
    let ang = l.ang; if (w < d && (type === 'slab' || type === 'hsbc' || type === 'twin' || type === 'blade' || type in landmarks)) ang += Math.PI / 2;
    const sw = ang !== l.ang;
    jobs.push({ type, x: l.x, z: l.z, w: sw ? d : w, d: sw ? w : d, h, ang, r });
  }
  for (const l of infill) {
    const h = Math.min(HMAX, 10 + plotR() * 26 + 9 * Math.sin(l.x / 95) ** 2);
    const type = plotR() < 0.47 ? 'loft' : 'midrise';
    jobs.push({ ...l, w: l.w - 2.4, d: l.d - 2.4, h, type, minor: true });
  }
  assignDetail(jobs, low, gen);
  jobs.sort((a, b) => a.r - b.r);
  jobs.forEach((j, i) => { j.id = i + 1; });

  const routes = new Map();
  let edgeCount = 0;
  const lineSeg = (g, L) => (A, ya, B, yb) => { const c = g.c, s = g.s; L.p.push(g.ox + A[0] * c - A[1] * s, ya, g.oz + A[0] * s + A[1] * c, g.ox + B[0] * c - B[1] * s, yb, g.oz + B[0] * s + B[1] * c); L.b.push(g.bias, g.seed, g.bias, g.seed); };
  // 点云的候选点：按立面面积均匀采样，最后抽到预算以内
  const DENS = [0.011, 0.0085, 0.006].map((d) => d * (low ? 0.45 : 1));
  function buildOne(j) {
    const lod = j.lod;
    const [g, L] = getChunk(j.x, j.z, lod);
    // 24 位整数散列转 Float32，点云中的每个源点都能找到唯一的一栋楼。
    const seed = (Math.imul(j.id, 0x9e3779b1) >>> 8) / 16777216;
    const R = rng(j.id * 32647), bias = R();
    g.frame(j.x, j.z, j.ang).bld(4, 3.6, bias, seed);
    const edge0 = L.p.length/6, start = g.vc;
    const ctx = { lod, R, roof, roofR: rng(j.id * 12931), lines: { seg: lineSeg(g, L) }, parts: { dens: DENS[lod], add: (x, y, z) => { parts.p.push(g.ox + x * g.c - z * g.s, y, g.oz + x * g.s + z * g.c); parts.r.push(seed); } } };
    // 高层：先一圈裙楼，塔身退进去
    let tw = j.w, td = j.d;
    if (!j.hero && j.h > 78 && Math.min(j.w, j.d) > 30 && PODIUM.has(j.type)) {
      const ph = 15 + R() * 12;
      tier(g, ctx, shp.rect(j.w, j.d), 0, ph, style(R() < 0.5 ? 'grid' : 'ribbon', { clad: R() < 0.5 ? MAT.STONE : MAT.CONC }), { base: { h: 7 } });
      ctx.plinth = ph;
      tw *= 0.76; td *= 0.76;
    }
    const top = TYPES[j.type](g, ctx, tw, td, j.h) || j.h;
    const count = L.p.length/6 - edge0;
    // 径向剥离，镜头两侧的街区最后启程。脚和椅架成形时前景仍然读得出楼房。
    const depth = .85*j.x-.527*j.z, side = .527*j.x+.85*j.z;
    const wing = Math.exp(-(((depth-350)/422)**2 + ((Math.abs(side)-515)/237)**2));
    routes.set(seed, { angle: Math.atan2(j.z-HOME.z,j.x-HOME.x), priority: j.r+3100*wing, count, g, start, end: g.vc });
    edgeCount += count;
    // 设备只由各楼型按自身屋面的实际轮廓生成，避免机械间叠在另一层机械间或挑空处上方。
    if (j.type !== 'home' && top > 165 && R() < 0.18) beacons.push(j.x, top + 1.5, j.z); // 只有最高的一些楼顶上有障碍灯
  }

  // ---------- 地面：沥青路面、抬高的人行道街区、塔下的圆形广场 ----------
  function buildGround() {
    const g = new GB(65536); g.frame(0, 0, 0).bld(4, 4, 0.5, 0.5);
    // 车行面压低，避免远景与单独铺装的主路争抢深度。
    const E = 9500; g.poly(shp.rect(2*E, 2*E), -.24, true, MAT.ROAD, 0);
    for (const b of blocks) {
      g.frame(b.x, b.z, b.ang).bld(4, 4, 0.5, R());
      const sw = Math.min(2.45, b.st*.35), w = b.w + 2*sw, d = b.d + 2*sw;
      const pts = b.r < MID ? shp.cham(w, d, sw) : shp.rect(w,d);
      g.poly(pts, 0.15, true, MAT.WALK, 0, 1);
      if (b.r < MID) for (const e of edges(pts)) g.wall(e.A, e.B, -.24, 0.15, e.n, 0, MAT.CURB, 2, 0.6, 1);
    }
    g.frame(0, 0, 0).bld(4, 4, 0.25, 0.3);
    g.poly(shp.ngon(PLAZA_R - 12, 64), .12, true, MAT.PAVE, 0, 1);
    return g;
  }

  // ---------- 大道和环路的中线（画光照图、摆路灯、放车流用） ----------
  const arterials = planStreets({ rings: RING0, ringR, radials, radA, RMAX });

  // ---------- 街道的光：一张俯视的光照图。R 路灯和车道的光，G 街区的轮廓线（扫描后的平面图） ----------
  // 画在画布上，再读回像素上传：Safari 把半透明的画布直接拷给显卡时会出错
  const lampPts = [];
  function buildLightmap() {
    const S = low ? 1024 : 2048, c = document.createElement('canvas'); c.width = c.height = S; const x = c.getContext('2d');
    const k = S / (2 * LMR), px = (v) => (v + LMR) * k;
    x.fillStyle = '#000'; x.fillRect(0, 0, S, S);
    const each = (fn) => { for (const b of blocks) { x.save(); x.translate(px(b.x), px(b.z)); x.rotate(b.ang); fn(b); x.restore(); } };
    // 普通街道：每个街区连同它四周半条街
    x.globalCompositeOperation = 'lighten'; x.fillStyle = 'rgb(23,0,0)';
    each((b) => x.fillRect((-b.w / 2 - b.st) * k, (-b.d / 2 - b.st) * k, (b.w + b.st * 2) * k, (b.d + b.st * 2) * k));
    // 大道和环路更亮
    x.strokeStyle = 'rgb(34,0,0)'; x.lineCap = 'round'; x.lineJoin = 'round';
    for (const a of arterials) { x.lineWidth = Math.max(1.5, a.w * k); x.beginPath(); a.pts.forEach(([u, v], i) => (i ? x.lineTo(px(u), px(v)) : x.moveTo(px(u), px(v)))); x.stroke(); }
    x.fillStyle = 'rgb(22,0,0)'; x.beginPath(); x.arc(px(0), px(0), PLAZA_R * k, 0, TAU); x.fill();
    // 街区里面暗下来，只留一点内院的光
    x.globalCompositeOperation = 'source-over'; x.fillStyle = 'rgb(8,0,0)';
    each((b) => x.fillRect((-b.w / 2) * k, (-b.d / 2) * k, b.w * k, b.d * k));
    // 路灯：沿街区四周、沿大道两侧各一串光斑
    x.globalCompositeOperation = 'lighter';
    const sp = document.createElement('canvas'); sp.width = sp.height = 16; { const g = sp.getContext('2d'), gr = g.createRadialGradient(8, 8, 0, 8, 8, 8); gr.addColorStop(0, 'rgba(255,0,0,.4)'); gr.addColorStop(1, 'rgba(255,0,0,0)'); g.fillStyle = gr; g.fillRect(0, 0, 16, 16); }
    const variation = rng(9062);
    const spot = (wx, wz, keep, major = false) => {
      const rr = Math.max(1.55, (major ? 15 : 10)*k);
      x.globalAlpha = (major ? .58 : .34) + .38*variation();
      x.drawImage(sp, px(wx) - rr, px(wz) - rr, rr * 2, rr * 2);
      if (keep) lampPts.push(wx, 9.2, wz);
    };
    const LAMP_R = low ? 1000 : 2100;
    for (const b of blocks) {
      if (b.r > LAMP_R + 500) continue;
      const cs = Math.cos(b.ang), sn = Math.sin(b.ang), step = 33, o = 2.2, keep = b.r < LAMP_R;
      const put = (lx, lz) => spot(b.x + lx * cs - lz * sn, b.z + lx * sn + lz * cs, keep);
      for (let u = -b.w / 2 + 6; u < b.w / 2; u += step) { put(u, -b.d / 2 - o); put(-u, b.d / 2 + o); }
      for (let u = -b.d / 2 + 6; u < b.d / 2; u += step) { put(-b.w / 2 - o, u); put(b.w / 2 + o, -u); }
    }
    for (const a of arterials) for (const { lamp: [u,,v] } of a.lights) spot(u, v, Math.hypot(u, v) <= LAMP_R, true);
    // 公园：几条小路的灯
    for (const p of parks) for (let i = 0; i < 46; i++) { const u = p.cx + rnd(-320, 320), v = p.cz + rnd(-320, 320); if (p.inside(u, v, 20)) spot(u, v, p.r < LAMP_R && i % 3 === 0); }
    // 街区轮廓（G 通道）
    x.globalAlpha = 1; x.strokeStyle = 'rgb(0,255,0)'; x.lineWidth = 1;
    each((b) => x.strokeRect((-b.w / 2) * k, (-b.d / 2) * k, b.w * k, b.d * k));
    // B 只存放射大道与环路的走向。街灯光斑不进入线框阶段。
    x.strokeStyle = 'rgb(0,0,255)'; x.lineWidth = 1.2;
    for (const a of arterials) {
      x.beginPath();
      a.pts.forEach(([u,v],i) => i ? x.lineTo(px(u),px(v)) : x.moveTo(px(u),px(v)));
      x.stroke();
    }
    const img = x.getImageData(0, 0, S, S);
    const t = new THREE.DataTexture(new Uint8Array(img.data.buffer), S, S, THREE.RGBAFormat);
    t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.anisotropy = 4; t.needsUpdate = true;
    return t;
  }
  // ---------- 车流：按实际车道中心行驶。近处成对的前灯 / 尾灯共用速度和相位 ----------
  function buildCars() {
    const P = [], D = [], Rr = [], m = (low ? .58 : 1)*(gen.traffic ?? 1);
    const random = rng(7453);
    const stream = (x0, z0, x1, z1, n, road) => {
      const len = Math.hypot(x1 - x0, z1 - z0); if (len < 9) return;
      const dx = (x1 - x0) / len, dz = (z1 - z0) / len;
      const pair = road && Math.hypot(x0, z0) < (low ? 620 : 1250);
      for (let i = 0; i < n; i++) {
        const dir = random() < .5 ? 1 : -1;
        const lane = road ? road.island + (Math.floor(random()*road.lanes) + .5)*road.lane : 1.7;
        const speed = (road ? 10 : 6) + random()*5, phase = random();
        for (const bulb of (pair ? [-.73, .73] : [0])) {
          const off = dir*lane + bulb;
          P.push((dir > 0 ? x0 : x1) - dz*off, .88, (dir > 0 ? z0 : z1) + dx*off);
          D.push(dx*dir, dz*dir, len, 0); Rr.push(speed/len, phase, random());
        }
      }
    };
    for (const a of arterials) for (let i = 0; i < a.pts.length - 1; i++) {
      const p = a.pts[i], q = a.pts[i+1], rm = Math.hypot(p[0], p[1]);
      if (rm > (low ? 1400 : 2500)) continue;
      const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
      stream(...p, ...q, Math.round(len*.055*a.lanes*m*(rm < 900 ? 1.4 : 1)), a);
    }
    for (const b of blocks) { // 街区之间的小街：沿街区的长边
      if (b.st < 6 || b.r > (low ? 1000 : 1900) || random() >= .26*m) continue;
      const cs = Math.cos(b.ang), sn = Math.sin(b.ang), o = (b.d / 2 + b.st - 1) * (random() < .5 ? 1 : -1), L = b.w*.5 + b.st;
      stream(b.x - L * cs - o * sn, b.z - L * sn + o * cs, b.x + L * cs - o * sn, b.z + L * sn + o * cs, 2);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('aD', new THREE.Float32BufferAttribute(D, 4)); g.setAttribute('aR', new THREE.Float32BufferAttribute(Rr, 3));
    const pm = new THREE.Points(g, carMat); pm.frustumCulled = false; pm.renderOrder = 3; return pm;
  }

  // ---------- 渐进生成（不卡住页面）----------
  let done = false, resolveReady; const ready = new Promise((r) => (resolveReady = r));
  const meshes = [], lineMeshes = []; let lights = null, cars = null, tris = 0, lineCount = 0;
  const points = { pos: null, seed: null, count: 0 };
  function addMesh(g) {
    if (!g.vc) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(g.P.slice(0, g.vc * 3), 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(g.N.slice(0, g.vc * 3), 3, true));
    geo.setAttribute('aA', new THREE.BufferAttribute(g.A.slice(0, g.vc * 4), 4, true));
    geo.setAttribute('aUV', new THREE.BufferAttribute(g.U.slice(0, g.vc * 2), 2, false));
    geo.setAttribute('aB', new THREE.BufferAttribute(g.B.slice(0, g.vc * 4), 4, true));
    geo.setIndex(new THREE.BufferAttribute(g.I.slice(0, g.ic), 1));
    geo.computeBoundingSphere(); tris += g.ic / 3;
    const m = new THREE.Mesh(geo, mat);
    let last = 0;
    for (let i = 2; i < g.vc*4; i += 4) last = Math.max(last,g.B[i]);
    m.userData.last = last/255; m.matrixAutoUpdate = false; group.add(m); meshes.push(m); return m;
  }
  function addLines(L) {
    if (!L.p.length) return;
    for (let i = 0; i < L.b.length; i += 2) L.b[i] = routes.get(L.b[i+1]).rank;
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(L.p, 3)); geo.setAttribute('aB', new THREE.Float32BufferAttribute(L.b, 2));
    geo.computeBoundingSphere(); lineCount += L.p.length / 6;
    const m = new THREE.LineSegments(geo, lineMat); m.matrixAutoUpdate = false; m.renderOrder = 2; group.add(m); lineMeshes.push(m);
  }
  function finalize() {
    // 同一幢的暗面、线框和窗格在同一刻启程。复用 aB.z 存出发次序。
    let previous = 0;
    for (const route of [...routes.values()].sort((a,b) => a.priority - b.priority)) {
      route.rank = (previous+route.count*.5)/edgeCount;
      previous += route.count;
      const angle = Math.round(255*(route.angle/TAU+.5));
      for (let i = route.start; i < route.end; i++) {
        route.g.B[4*i+2] = Math.round(255*route.rank);
        route.g.A[4*i+1] = angle; // 网格与线共用抬升方向。地面单独生成，不写这个字段。
      }
      route.g = null;
    }
    U.uLM.value = buildLightmap();
    const ground = addMesh(buildGround()); ground.userData.ground = true; ground.frustumCulled = false;
    // 地面和单独铺的主路几乎共面。房间里镜头的近裁面只有几厘米，一公里外深度只分得清一米上下，
    // 镜头挪半个像素，两层谁在上面就换一次，整条大街一亮一暗。压低几十厘米没用，
    // 要按深度缓冲的刻度把地面往后推：polygonOffset 的单位就是那个刻度，远近都管用。Direct：城市 · 地面让路
    groundMat = mat.clone(); groundMat.uniforms = mat.uniforms; ground.material = groundMat; setGroundPush();
    const streets = addMesh(buildStreets(arterials, gen.roadMark ?? 1, low)); streets.userData.streets = true;
    for (const [k, g] of chunks) { addMesh(g); addLines(lineChunks.get(k)); }
    chunks.clear(); lineChunks.clear();
    // 路灯、障碍灯
    { const a = lampPts.length / 3, b = beacons.length / 3, n = a + b, P = new Float32Array(n * 3), K = new Float32Array(n * 2);
      P.set(lampPts); P.set(beacons, a * 3);
      for (let i = 0; i < n; i++) { K[i * 2] = i < a ? 0 : 1; K[i * 2 + 1] = R(); }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(P, 3)); g.setAttribute('aK', new THREE.BufferAttribute(K, 2));
      lights = new THREE.Points(g, lampMat); lights.frustumCulled = false; lights.renderOrder = 3; group.add(lights); }
    cars = buildCars(); group.add(cars);
    // 点云候选点抽到预算以内（保持均匀：洗牌后取前 N 个）
    { const n = parts.r.length, N = Math.min(n, pointBudget), idx = new Uint32Array(n); for (let i = 0; i < n; i++) idx[i] = i;
      for (let i = 0; i < N; i++) { const j = i + ((R() * (n - i)) | 0), t = idx[i]; idx[i] = idx[j]; idx[j] = t; }
      points.pos = new Float32Array(N * 3); points.seed = new Float32Array(N); points.count = N;
      for (let i = 0; i < N; i++) { const s = idx[i]; points.pos[i * 3] = parts.p[s * 3]; points.pos[i * 3 + 1] = parts.p[s * 3 + 1]; points.pos[i * 3 + 2] = parts.p[s * 3 + 2]; points.seed[i] = parts.r[s]; }
      parts.p = parts.r = null; }
    done = true; onProgress(1); resolveReady(stats());
  }
  const stats = () => ({ lod: [0,1,2].map(level => jobs.filter(j => j.lod === level).length), buildings: jobs.length, blocks: blocks.length, parks: parks.length, tris, lines: lineCount, points: points.count, lamps: lampPts.length / 3, meshes: meshes.length + lineMeshes.length });
  let ji = 0;
  function work() {
    const t0 = performance.now();
    while (ji < jobs.length && performance.now() - t0 < 30) buildOne(jobs[ji++]);
    onProgress(0.95 * ji / jobs.length);
    if (ji < jobs.length) setTimeout(work, 0); else setTimeout(finalize, 0);
  }
  setTimeout(work, 0);

  // 天空、光幕（扫描波的波前）
  const sky = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), skyMat); sky.frustumCulled = false; sky.renderOrder = -10; group.add(sky);
  const curtain = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 192, 1, true).translate(0, 0.5, 0), curtainMat); curtain.frustumCulled = false; curtain.renderOrder = 5; group.add(curtain);

  // 波走过以后，整块已经删干净的网格和线框就不再画了
  function cull() {
    const s = U.uScan.value, band = U.uBand.value;
    for (const m of meshes) {
      if (m.userData.ground) continue;
      if (m.userData.streets) { m.visible = s < RMAX + band*1.5; continue; }
      // 线框有遮挡才读得出前后关系。楼体起飞后才收走它的深度。
      m.visible = U.uMorph.value < (1-FLIGHT)*m.userData.last+FLIGHT*.19;
    }
    for (const m of lineMeshes) {
      const b = m.geometry.boundingSphere, d = Math.hypot(b.center.x - HOME.x, b.center.z - HOME.z);
      m.frustumCulled = U.uMorph.value <= 0; // 航行中会离开原先的包围球
      m.visible = (s - (d - b.radius)) / band + 0.15 > 0.9 && U.uLine.value > 0.004;
    }
    if (lights) lights.visible = cars.visible = U.uLights.value > 0.01 && s < RMAX + band;
    // 光幕：出发时淡入，走出城市边缘时淡出
    const ck = Math.min(1, Math.max(0, s / 160)) * Math.min(1, Math.max(0, (RMAX + 500 - s) / 700));
    U.uCurtain.value = ck; curtain.visible = ck > 0.002;
  }

  return {
    group, ready, uniforms: U, points, lineMeshes, routes, RMAX, sky, stats,
    setGroundPush,
    get done() { return done; },
    // scan：波前走到离房间多少米（负数 = 还没开始）
    update(time, scan) { U.uTime.value = time; U.uScan.value = scan; cull(); },
    scanEnd: RMAX + 300 * 5.2,
  };
}
