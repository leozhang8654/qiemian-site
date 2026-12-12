// 虚拟城市：先造一座可信的现实大都市，再让它一步步还原成程序
// 空间结构：中央广场（少年所在）→ 一条向北的大道形成街道峡谷，尽头是超高层地标 → 曼哈顿式长街区（西、北）
//          → 高架路分隔出东侧斜向的香港 / 东京式密集街区 → 远处天际线淡入雾中
// 精度分三层：近处（立面真实凹凸、雨棚、设备、消防梯）、中景（体块退台 + 平面立面）、远景（体块与轮廓）
import * as THREE from 'three';
import { GB, MAT, TYPES, shp, rng, style, tier, edges } from './citygeo.js';
import { makeCityMaterials } from './citymat.js';

export function buildCity({ atlas, low = false, renderer, pixelRatio = 1 }) {
  const R = rng(20261211), rnd = (a, b) => a + R() * (b - a);
  const group = new THREE.Group();
  const sun = new THREE.Vector3(-0.35, 0.22, -0.91).normalize();
  const U = { uP: { value: 0 }, uTime: { value: 0 }, uClay: { value: 0 }, uFogD: { value: 0.00055 }, uFogC: { value: new THREE.Color(0.016, 0.026, 0.023) }, uSun: { value: sun }, uAtlas: { value: atlas }, uPx: { value: pixelRatio }, uVis: { value: 1 }, uVirtRate: { value: 0.08 }, uVirtP: { value: 0.5 } };
  const env = makeEnv(renderer);
  const { mat, lineMat, partMat } = makeCityMaterials({ atlas, envMap: env, U });

  const RMAX = low ? 1900 : 2600, NEAR_N = low ? 230 : 340, NEAR_S = low ? 150 : 210, MID = low ? 750 : 1050;
  const lodOf = (x, z) => { const r = Math.hypot(x, z); return r < (z < 0 ? NEAR_N : NEAR_S) ? 0 : r < MID ? 1 : 2; };

  // ---------- 高架路走向 ----------
  const H1 = { h: 11, w: 22, pts: [[-2700, -330], [-1500, -300], [-700, -262], [-250, -228], [0, -215], [260, -232], [450, -262], [800, -330], [1400, -470], [2700, -700]] };
  const H2 = { h: 19, w: 22, pts: [[455, -2700], [452, -1400], [450, -600], [450, -262], [452, 200], [458, 900], [470, 2700]] };
  const RAMP = { h0: 11, h1: 19, w: 11, pts: [[300, -240], [390, -262], [430, -230], [446, -170], [450, -90]] };
  const polyline = (pts, step = 12) => { const c = new THREE.CatmullRomCurve3(pts.map(([x, z]) => new THREE.Vector3(x, 0, z))); const n = Math.ceil(c.getLength() / step); return c.getSpacedPoints(n).map((p) => [p.x, p.z]); };
  const hwys = [H1, H2].map((h) => ({ ...h, line: polyline(h.pts) }));
  const nearHwy = (x, z, pad) => hwys.some((h) => h.line.some(([a, b]) => Math.abs(a - x) < h.w / 2 + pad && Math.abs(b - z) < h.w / 2 + pad && Math.hypot(a - x, b - z) < h.w / 2 + pad));

  // ---------- 高度场：几个商务区形成天际线的峰，其他地方是中低层 ----------
  const CBD = [[0, -1120, 330, 340], [-720, -540, 220, 300], [980, -420, 170, 380], [760, 720, 85, 420], [-980, 760, 70, 460], [-150, -420, 120, 220]];
  const nz2 = (x, z) => Math.sin(x * 0.0041 + 1.3) * Math.cos(z * 0.0037 - 0.7) * 0.5 + Math.sin(x * 0.011 - z * 0.009) * 0.3;
  const Hf = (x, z) => { let h = 16 + 10 * (nz2(x, z) + 0.6); for (const [cx, cz, a, s] of CBD) h += a * Math.exp(-((x - cx) ** 2 + (z - cz) ** 2) / (2 * s * s)); return h; };

  // ---------- 地块 ----------
  const lots = [], blocks = [];
  const PLAZA = { x0: -60, x1: 60, z0: -43, z1: 43 };
  const heroes = [];
  // 广场四周和大道尽头的主角建筑（手工布置）
  heroes.push({ type: 'deco', x: -55, z: -70, w: 74, d: 48, h: 232, ang: 0 });
  heroes.push({ type: 'slab', x: 52, z: -78, w: 60, d: 24, h: 150, ang: 0 });
  heroes.push({ type: 'midrise', x: 52, z: -52, w: 60, d: 14, h: 9, ang: 0 });
  heroes.push({ type: 'brutal', x: -80, z: 0, w: 32, d: 50, h: 44, ang: 0 });
  heroes.push({ type: 'hsbc', x: 80, z: 0, w: 50, d: 32, h: 168, ang: Math.PI / 2 });
  heroes.push({ type: 'twist', x: 0, z: -1170, w: 84, d: 84, h: 560, ang: 0.2 });
  heroes.push({ type: 'prism', x: 250, z: -900, w: 70, d: 70, h: 380, ang: 0.35 });
  heroes.push({ type: 'twin', x: -250, z: -960, w: 80, d: 50, h: 300, ang: 0 });
  heroes.push({ type: 'cylinder', x: 140, z: -560, w: 50, d: 50, h: 210, ang: 0 });
  heroes.push({ type: 'office', x: -360, z: -700, w: 60, d: 48, h: 260, ang: 0 });
  const heroHit = (x, z, hw, hd) => heroes.some((b) => { const r = Math.max(b.w, b.d) / 2 + 4; return Math.abs(x - b.x) < r + hw && Math.abs(z - b.z) < r + hd; });

  // 地块切分：一个街区按真实城市的方式切成大小不一的地块
  function cutBlock(bx, bz, bw, bd, ang, ox, oz, dist) {
    const toW = (lx, lz) => [ox + lx * Math.cos(ang) - lz * Math.sin(ang), oz + lx * Math.sin(ang) + lz * Math.cos(ang)];
    const [cx, cz] = toW(bx, bz); const h0 = Hf(cx, cz), far = dist > MID;
    const out = [];
    const row = (z0, dd, minW, maxW) => { let x = bx - bw / 2; while (x < bx + bw / 2 - 1) { let w = Math.min(rnd(minW, maxW), bx + bw / 2 - x); if (bx + bw / 2 - (x + w) < minW * 0.7) w = bx + bw / 2 - x; out.push([x + w / 2, z0, w, dd]); x += w; } };
    if (far) { if (R() < 0.5) out.push([bx, bz, bw, bd]); else { row(bz - bd / 4, bd / 2, bw * 0.4, bw); row(bz + bd / 4, bd / 2, bw * 0.4, bw); } }
    else if (h0 > 130 && R() < 0.75) { if (R() < 0.5) out.push([bx, bz, bw, bd]); else row(bz, bd, bw * 0.45, bw * 0.6); }
    else if (h0 > 60) { if (R() < 0.5) row(bz, bd, 26, 46); else { row(bz - bd / 4, bd / 2, 22, 40); row(bz + bd / 4, bd / 2, 22, 40); } }
    else if (R() < 0.25 && bw > 50) { // 中间一条小巷
      const a = bw / 2 - 3; row(bz - bd / 4, bd / 2, 14, 26); row(bz + bd / 4, bd / 2, 14, 26); out.forEach((l) => { if (Math.abs(l[0] - bx) < 3) l[2] = Math.max(4, l[2] - 6); }); void a; }
    else { row(bz - bd / 4, bd / 2, 13, 28); row(bz + bd / 4, bd / 2, 13, 28); }
    for (const [lx, lz, w, d] of out) { const [x, z] = toW(lx, lz); lots.push({ x, z, w, d, ang }); }
  }
  // 西、北、南：曼哈顿式网格（南北向大道 110 米一条，东西向街道 70 米一条）
  {
    const AX = 110, AW = 26, SZ = 70, SW = 16;
    for (let k = -24; k <= 3; k++) for (let j = -38; j <= 30; j++) {
      const x0 = k * AX + AW / 2, x1 = (k + 1) * AX - AW / 2, z0 = 35 + j * SZ + SW / 2, z1 = 35 + (j + 1) * SZ - SW / 2;
      const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, r = Math.hypot(cx, cz);
      if (r > RMAX || x1 > 430) continue;
      blocks.push({ x: cx, z: cz, w: x1 - x0, d: z1 - z0, ang: 0, r });
      cutBlock(cx, cz, x1 - x0, z1 - z0, 0, 0, 0, r);
    }
  }
  // 东：高架路另一侧，斜 22° 的密集小街区（香港 / 东京）
  {
    const ang = -0.38, ox = 470, oz = 0, AX = 82, AW = 14, SZ = 62, SW = 10;
    for (let k = 0; k <= 30; k++) for (let j = -46; j <= 46; j++) {
      const lx = k * AX + AX / 2, lz = j * SZ + SZ / 2, w = AX - AW, d = SZ - SW;
      const x = ox + lx * Math.cos(ang) - lz * Math.sin(ang), z = oz + lx * Math.sin(ang) + lz * Math.cos(ang), r = Math.hypot(x, z);
      if (r > RMAX) continue;
      const cs = [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]].map(([a, b]) => ox + (lx + a) * Math.cos(ang) - (lz + b) * Math.sin(ang));
      if (Math.min(...cs) < 478) continue;
      blocks.push({ x, z, w, d, ang, r });
      cutBlock(lx, lz, w, d, ang, ox, oz, r);
    }
  }

  // ---------- 楼型选择 ----------
  const W = (o) => { let s = 0; for (const k in o) s += o[k]; let t = R() * s; for (const k in o) { t -= o[k]; if (t <= 0) return k; } return Object.keys(o)[0]; };
  function chooseType(x, z, w, d, h) {
    const east = x > 470, m = Math.min(w, d);
    if (h < 32) return east ? W({ tokyo: 6, midrise: 2, loft: 1 }) : W({ loft: 4, midrise: 4, tokyo: 1, brutal: 0.6 });
    if (h < 75) return east ? W({ tokyo: 3, midrise: 2, hkres: 2, office: 1, capsule: m > 20 ? 0.4 : 0 }) : W({ midrise: 3, loft: x < -150 ? 3 : 1.5, brutal: 1.2, office: 1, deco: 1 });
    if (east) return W({ hkres: z < 300 ? 5 : 2, office: 2, twin: w > 60 ? 0.8 : 0, hsbc: m > 34 ? 0.5 : 0, cylinder: m > 30 ? 0.5 : 0 });
    const cbd = Math.hypot(x, z + 1120) < 650;
    return W({ deco: x < -150 ? 3 : 1.2, slab: 1.5, office: 2.5, twin: w > 60 ? 0.6 : 0, cylinder: m > 32 ? 0.6 : 0, hsbc: m > 34 ? 0.4 : 0, prism: cbd && h > 200 && m > 40 ? 0.8 : 0, twist: cbd && h > 260 && m > 50 ? 0.8 : 0, brutal: h < 110 ? 0.6 : 0 });
  }

  // ---------- 生成任务 ----------
  const chunks = new Map(), lineChunks = new Map();
  const getChunk = (x, z, lod) => { const k = `${lod}_${Math.floor(x / 500)}_${Math.floor(z / 500)}`; if (!chunks.has(k)) { chunks.set(k, new GB(lod === 0 ? 65536 : 16384)); lineChunks.set(k, { p: [], b: [] }); } return [chunks.get(k), lineChunks.get(k)]; };
  const parts = { p: [], r: [] };
  const jobs = [];
  for (const b of heroes) jobs.push({ ...b, hero: true });
  for (const l of lots) {
    const r = Math.hypot(l.x, l.z);
    if (l.x > PLAZA.x0 - 2 && l.x < PLAZA.x1 + 2 && l.z > PLAZA.z0 - 2 && l.z < PLAZA.z1 + 2) continue;
    if (Math.abs(l.x - 0) < 14 && l.z < -40) continue; // 大道
    if (heroHit(l.x, l.z, l.w / 2, l.d / 2)) continue;
    if (nearHwy(l.x, l.z, Math.max(l.w, l.d) / 2 + 8)) continue;
    const inset = rnd(0.4, 2.2), w = l.w - inset * 2, d = l.d - inset * 2; if (w < 7 || d < 7) continue;
    let h = Hf(l.x, l.z) * rnd(0.55, 1.35); if (R() < 0.04 && r > 300) h *= 1.8; // 偶尔一栋突出的高楼
    h = Math.max(9, Math.min(h, Math.min(w, d) * 8.5));
    if (Math.hypot(l.x, l.z) < 260) h = Math.min(h, 28 + Math.hypot(l.x, l.z) * 0.55); // 广场附近不压迫镜头
    const type = chooseType(l.x, l.z, w, d, h);
    let ang = l.ang; if (w < d && (type === 'slab' || type === 'hsbc' || type === 'twin')) ang += Math.PI / 2;
    const sw = ang !== l.ang;
    jobs.push({ type, x: l.x, z: l.z, w: sw ? d : w, d: sw ? w : d, h, ang, r });
  }
  jobs.forEach((j) => { j.r = Math.hypot(j.x, j.z); });
  jobs.sort((a, b) => a.r - b.r);

  const lineSeg = (g, L) => (A, ya, B, yb) => { const c = g.c, s = g.s; L.p.push(g.ox + A[0] * c - A[1] * s, ya, g.oz + A[0] * s + A[1] * c, g.ox + B[0] * c - B[1] * s, yb, g.oz + B[0] * s + B[1] * c); L.b.push(g.bias, g.seed, g.bias, g.seed); };
  function buildOne(j) {
    const lod = j.hero ? (j.r < 400 ? 0 : j.r < MID ? 1 : 2) : lodOf(j.x, j.z);
    const [g, L] = getChunk(j.x, j.z, lod);
    const seed = R(), bias = Math.min(1, Math.max(0, R() * 0.85 + (j.r > 900 ? 0.1 : 0) + (j.hero ? 0.15 : 0)));
    g.frame(j.x, j.z, j.ang).bld(4, 3.6, bias, seed);
    const pr = lod === 0 ? 0.0022 : lod === 1 ? 0.00045 : 0; const pd = low ? pr * 0.5 : pr;
    const ctx = { lod, R, lines: { seg: lineSeg(g, L) }, parts: pd ? { dens: pd, add: (x, y, z) => { parts.p.push(g.ox + x * g.c - z * g.s, y, g.oz + x * g.s + z * g.c); parts.r.push(bias, seed, R()); } } : null };
    TYPES[j.type](g, ctx, j.w, j.d, j.h);
  }

  // ---------- 地面：沥青路面、抬高的人行道街区、广场铺地 ----------
  function buildGround() {
    const g = new GB(65536); g.frame(0, 0, 0).bld(4, 4, 0.5, 0.5);
    g.quad([-4000, -0.03, -4000], [4000, -0.03, -4000], [4000, -0.03, 4000], [-4000, -0.03, 4000], [0, 1, 0], MAT.ROAD, 0, 1);
    for (const b of blocks) {
      if (b.r > MID + 300) continue;
      g.frame(b.x, b.z, b.ang).bld(4, 4, Math.min(1, R() * 0.8 + 0.1), R());
      const pts = shp.rect(b.w, b.d); g.poly(pts, 0.15, true, MAT.WALK, 0, 1);
      if (b.r < MID) for (const e of edges(pts)) g.wall(e.A, e.B, -0.03, 0.15, e.n, 0, MAT.CURB, 2, 0.6, 1);
    }
    g.frame(0, 0, 0).bld(4, 4, 0.25, 0.3);
    g.poly(shp.rect(PLAZA.x1 - PLAZA.x0, PLAZA.z1 - PLAZA.z0), -0.012, true, MAT.PAVE, 0, 1);
    // 广场北侧大道的路缘延续到广场边
    return g;
  }
  // ---------- 高架路：桥面、防撞墙、桥墩和盖梁 ----------
  function buildHighway(hw, g, L) {
    const line = polyline(hw.pts, 6), n = line.length, hw2 = hw.w / 2;
    g.frame(0, 0, 0).bld(4, 4, 0.55, 0.77);
    const hAt = (i) => (hw.h1 != null ? hw.h0 + (hw.h1 - hw.h0) * (i / (n - 1)) : hw.h);
    const side = (i) => { const a = line[Math.max(0, i - 1)], b = line[Math.min(n - 1, i + 1)], t = [b[0] - a[0], b[1] - a[1]], l = Math.hypot(t[0], t[1]) || 1; return [-t[1] / l, t[0] / l]; };
    for (let i = 0; i < n - 1; i++) {
      const p0 = line[i], p1 = line[i + 1], s0 = side(i), s1 = side(i + 1), y0 = hAt(i), y1 = hAt(i + 1), th = 1.6;
      if (Math.hypot(p0[0], p0[1]) > RMAX + 200) continue;
      const P = (p, s, k, y) => [p[0] + s[0] * k, y, p[1] + s[1] * k];
      g.quad(P(p0, s0, -hw2, y0), P(p1, s1, -hw2, y1), P(p1, s1, hw2, y1), P(p0, s0, hw2, y0), [0, 1, 0], MAT.ROAD, 0, 1);
      g.quad(P(p0, s0, -hw2, y0 - th), P(p1, s1, -hw2, y1 - th), P(p1, s1, hw2, y1 - th), P(p0, s0, hw2, y0 - th), [0, -1, 0], MAT.CONC, 0, 0.4);
      for (const k of [-1, 1]) {
        const o = [s0[0] * k, 0, s0[1] * k];
        g.quad(P(p0, s0, k * hw2, y0 - th), P(p1, s1, k * hw2, y1 - th), P(p1, s1, k * hw2, y1 + 1.05), P(p0, s0, k * hw2, y0 + 1.05), o, MAT.CONC, 0, [0.7, 0.7, 1, 1]);
        g.quad(P(p0, s0, k * (hw2 - 0.45), y0), P(p1, s1, k * (hw2 - 0.45), y1), P(p1, s1, k * (hw2 - 0.45), y1 + 1.05), P(p0, s0, k * (hw2 - 0.45), y0 + 1.05), [-o[0], 0, -o[2]], MAT.CONC, 2, [0.6, 0.6, 1, 1]);
        g.quad(P(p0, s0, k * (hw2 - 0.45), y0 + 1.05), P(p1, s1, k * (hw2 - 0.45), y1 + 1.05), P(p1, s1, k * hw2, y1 + 1.05), P(p0, s0, k * hw2, y0 + 1.05), [0, 1, 0], MAT.CONC, 2, 1);
        L.p.push(...P(p0, s0, k * hw2, y0 + 1.05), ...P(p1, s1, k * hw2, y1 + 1.05)); L.b.push(0.55, 0.77, 0.55, 0.77);
      }
      if (i % 5 === 2) { // 桥墩 + 盖梁
        const c = p0, s = s0, y = y0 - th; g.frame(c[0], c[1], Math.atan2(s[1], s[0])).bld(4, 4, 0.55, 0.77);
        const two = hw.w > 15; for (const k of two ? [-4.5, 4.5] : [0]) g.box(k, 0, 0, 2.2, y - 1.6, 2.2, MAT.CONC, 1, 0.9);
        g.box(0, y - 1.6, 0, hw.w * 0.75, 1.6, 2.6, MAT.CONC, 1, 0.8, true);
        g.frame(0, 0, 0);
      }
    }
  }

  // ---------- 渐进生成（不卡住页面）----------
  let done = false, resolveReady; const ready = new Promise((r) => (resolveReady = r));
  let ji = 0;
  function finalize() {
    const ground = buildGround(); addMesh(ground);
    const hg = new GB(32768), hl = { p: [], b: [] }; for (const h of [...hwys, RAMP]) buildHighway(h, hg, hl); addMesh(hg); addLines(hl);
    for (const [k, g] of chunks) { addMesh(g); addLines(lineChunks.get(k)); }
    // 粒子
    const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.Float32BufferAttribute(parts.p, 3)); pg.setAttribute('aR', new THREE.Float32BufferAttribute(parts.r, 3));
    const pts = new THREE.Points(pg, partMat); pts.frustumCulled = false; group.add(pts);
    done = true; resolveReady(stats());
  }
  let tris = 0, lineCount = 0;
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
    const m = new THREE.Mesh(geo, mat); m.matrixAutoUpdate = false; group.add(m);
  }
  function addLines(L) {
    if (!L.p.length) return;
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(L.p, 3)); geo.setAttribute('aB', new THREE.Float32BufferAttribute(L.b, 2));
    geo.computeBoundingSphere(); lineCount += L.p.length / 6;
    const m = new THREE.LineSegments(geo, lineMat); m.matrixAutoUpdate = false; group.add(m);
  }
  const stats = () => ({ buildings: jobs.length, tris, lines: lineCount, particles: parts.p.length / 3, meshes: group.children.length });
  function work() {
    const t0 = performance.now();
    while (ji < jobs.length && performance.now() - t0 < 24) buildOne(jobs[ji++]);
    if (ji < jobs.length) setTimeout(work, 0); else finalize();
  }
  setTimeout(work, 0);

  return {
    group, ready, uniforms: U,
    update(time, P, vis = 1) { U.uTime.value = time; U.uP.value = P; U.uVis.value = vis; },
    setVirt(rate, p) { U.uVirtRate.value = rate; U.uVirtP.value = p; },
    setClay(v) { U.uClay.value = +v || 0; },
    get done() { return done; },
  };
}

// 城市专用环境光照：深色夜空，地平线一圈冷绿的城市光，供玻璃反射
function makeEnv(renderer) {
  const sc = new THREE.Scene();
  const m = new THREE.ShaderMaterial({ side: THREE.BackSide, vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: `varying vec3 vP; void main(){ vec3 d = normalize(vP); float y = d.y;
      vec3 c = vec3(.006,.009,.008) + vec3(.05,.08,.07)*exp(-abs(y)*9.) + vec3(.02,.03,.028)*max(-y, 0.);
      float a = atan(d.z, d.x); c += vec3(.12,.16,.14)*step(.97, fract(a*6.)) *exp(-abs(y - .05)*30.)*.5;
      c += vec3(.25,.3,.28)*smoothstep(.6, 1., y)*.15;
      gl_FragColor = vec4(c, 1.); }` });
  sc.add(new THREE.Mesh(new THREE.SphereGeometry(10, 32, 16), m));
  const pm = new THREE.PMREMGenerator(renderer); const t = pm.fromScene(sc, 0).texture; pm.dispose(); return t;
}
