// 城市几何：一个紧凑的几何累加器 + 十几种参照真实城市的楼型
// 原则：先造型。每栋楼由“体块 → 结构（壁柱、层间带、幕墙竖框）→ 次级构件（女儿墙、雨棚、阳台、设备）→ 细部（天线、空调机）”组成，
// 立面的凹凸是真实几何，不靠贴图。远处的楼只保留体块和轮廓，窗户由材质画出。
import * as THREE from 'three';

// 材质编号（与 citymat.js 对应）
export const MAT = { CONC: 0, GLASS: 1, METAL: 2, DARK: 3, STONE: 4, BRICK: 5, TILE: 6, SOLID: 7, FACADE: 8, ROAD: 9, WALK: 10, CURB: 11, PAVE: 12, WIN: 13, VOID: 14, PANEL: 15, SOFFIT: 16, FLUTE: 17 };
// 立面风格编号（远处平面立面用它决定窗户的画法）
export const STY = { deco: 1, curtain: 2, grid: 3, ribbon: 4, punched: 5, fins: 6, balcony: 7, solid: 8, louver: 9 };
// 构件层级：0 体块，1 主要结构，2 次级构件，3 细部（崩解时从 3 往 0 依次消失）

export function rng(seed) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// ---------- 几何累加器 ----------
export class GB {
  constructor(cap = 4096) { this.vc = 0; this.ic = 0; this._alloc(cap, cap * 2); this.frame(0, 0, 0); this.bld(4, 3.6, 0.5, 0.5); this.fu = null; }
  _alloc(vc, ic) {
    const o = this.P ? this : null;
    const P = new Float32Array(vc * 3), N = new Int8Array(vc * 3), A = new Uint8Array(vc * 4), U = new Int16Array(vc * 2), B = new Uint8Array(vc * 4), I = new Uint32Array(ic);
    if (o) { P.set(o.P.subarray(0, o.vc * 3)); N.set(o.N.subarray(0, o.vc * 3)); A.set(o.A.subarray(0, o.vc * 4)); U.set(o.U.subarray(0, o.vc * 2)); B.set(o.B.subarray(0, o.vc * 4)); I.set(o.I.subarray(0, o.ic)); }
    Object.assign(this, { P, N, A, U, B, I, vcap: vc, icap: ic });
  }
  _need(v, i) { if (this.vc + v > this.vcap || this.ic + i > this.icap) this._alloc(Math.max(this.vcap * 2, this.vc + v + 1024), Math.max(this.icap * 2, this.ic + i + 2048)); }
  frame(ox, oz, ang) { this.ox = ox; this.oz = oz; this.c = Math.cos(ang); this.s = Math.sin(ang); return this; }
  bld(bay, fh, bias, seed) { this.bay = bay; this.fh = fh; this.bias = bias; this.seed = seed; this.levelY = 0; this.bayStart = 0; return this; }
  _v(x, y, z, nx, ny, nz, ao, u, mat, lvl, sty) {
    const k = this.vc++, c = this.c, s = this.s;
    this.P[k * 3] = this.ox + x * c - z * s; this.P[k * 3 + 1] = y; this.P[k * 3 + 2] = this.oz + x * s + z * c;
    this.N[k * 3] = Math.round((nx * c - nz * s) * 127); this.N[k * 3 + 1] = Math.round(ny * 127); this.N[k * 3 + 2] = Math.round((nx * s + nz * c) * 127);
    this.A[k * 4] = Math.round(Math.max(0, Math.min(1, ao)) * 255); this.A[k * 4 + 1] = lvl; this.A[k * 4 + 2] = mat; this.A[k * 4 + 3] = sty;
    // 每段按真实层高算层数，避免退台或商铺层以上的窗格和楼板错位。
    // U 横向是第几个开间 × 存入 aB 的开间宽；纵向 0.01 层。
    const quantBay = Math.max(5, Math.min(255, Math.round(this.bay * 10)));
    const col = this.bayStart + u / this.bay;
    this.U[k * 2] = Math.max(-32000, Math.min(32000, Math.round(col * quantBay)));
    this.U[k * 2 + 1] = Math.round((Math.round(this.levelY / 3.7) + (y - this.levelY) / this.fh) * 100);
    this.B[k * 4] = Math.min(255, Math.round(this.bay * 10)); this.B[k * 4 + 1] = Math.min(255, Math.round(this.fh * 10)); this.B[k * 4 + 2] = Math.round(this.bias * 255); this.B[k * 4 + 3] = Math.round(this.seed * 255);
    return k;
  }
  // 四边形：按给定的朝向自动纠正顶点顺序。p 为局部坐标 [x,y,z]
  quad(p0, p1, p2, p3, n, mat, lvl, ao = 1, u = null, sty = 0) {
    const ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2], bx = p3[0] - p0[0], by = p3[1] - p0[1], bz = p3[2] - p0[2];
    let cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx; const L = Math.hypot(cx, cy, cz); if (L < 1e-9) return;
    cx /= L; cy /= L; cz /= L; let ps = [p0, p1, p2, p3], aos = Array.isArray(ao) ? ao : [ao, ao, ao, ao], us = u || [0, 0, 0, 0];
    if (n && cx * n[0] + cy * n[1] + cz * n[2] < 0) { ps = [p0, p3, p2, p1]; aos = [aos[0], aos[3], aos[2], aos[1]]; us = [us[0], us[3], us[2], us[1]]; cx = -cx; cy = -cy; cz = -cz; }
    this._need(4, 6); const b = this.vc;
    for (let i = 0; i < 4; i++) this._v(ps[i][0], ps[i][1], ps[i][2], cx, cy, cz, aos[i], us[i], mat, lvl, sty);
    const I = this.I; let j = this.ic; I[j++] = b; I[j++] = b + 1; I[j++] = b + 2; I[j++] = b; I[j++] = b + 2; I[j++] = b + 3; this.ic = j;
  }
  tri(p0, p1, p2, n, mat, lvl, ao = 1, sty = 0) {
    const ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2], bx = p2[0] - p0[0], by = p2[1] - p0[1], bz = p2[2] - p0[2];
    let cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx; const L = Math.hypot(cx, cy, cz); if (L < 1e-9) return;
    cx /= L; cy /= L; cz /= L; let ps = [p0, p1, p2];
    if (n && cx * n[0] + cy * n[1] + cz * n[2] < 0) { ps = [p0, p2, p1]; cx = -cx; cy = -cy; cz = -cz; }
    this._need(3, 3); const b = this.vc;
    for (let i = 0; i < 3; i++) this._v(ps[i][0], ps[i][1], ps[i][2], cx, cy, cz, ao, 0, mat, lvl, sty);
    this.I[this.ic++] = b; this.I[this.ic++] = b + 1; this.I[this.ic++] = b + 2;
  }
  // 竖直矩形：沿 2D 线段 A→B（局部 xz），法线 n2，向外偏移 off
  wall(A, B, y0, y1, n2, off, mat, lvl, ao0 = 1, ao1 = 1, u0 = 0, u1 = 0, sty = 0) {
    const ox = n2[0] * off, oz = n2[1] * off;
    this.quad([A[0] + ox, y0, A[1] + oz], [B[0] + ox, y0, B[1] + oz], [B[0] + ox, y1, B[1] + oz], [A[0] + ox, y1, A[1] + oz], [n2[0], 0, n2[1]], mat, lvl, [ao0, ao0, ao1, ao1], [u0, u1, u1, u0], sty);
  }
  // 多边形水平面（屋顶、楼板底面）
  poly(pts, y, up, mat, lvl, ao = 1, sty = 0) {
    if (pts.length === 4 || pts.length === 3) {
      const p = pts.map((q) => [q[0], y, q[1]]), n = [0, up ? 1 : -1, 0];
      if (pts.length === 4) this.quad(p[0], p[1], p[2], p[3], n, mat, lvl, ao, null, sty); else this.tri(p[0], p[1], p[2], n, mat, lvl, ao, sty); return;
    }
    const tris = THREE.ShapeUtils.triangulateShape(pts.map((q) => new THREE.Vector2(q[0], q[1])), []), n = [0, up ? 1 : -1, 0];
    for (const t of tris) this.tri([pts[t[0]][0], y, pts[t[0]][1]], [pts[t[1]][0], y, pts[t[1]][1]], [pts[t[2]][0], y, pts[t[2]][1]], n, mat, lvl, ao, sty);
  }
  // 局部坐标里的轴对齐盒子（不画底面）
  box(cx, cy, cz, sx, sy, sz, mat, lvl, ao = 1, bottom = false) {
    const x0 = cx - sx / 2, x1 = cx + sx / 2, y0 = cy, y1 = cy + sy, z0 = cz - sz / 2, z1 = cz + sz / 2, aB = ao * 0.7;
    this.quad([x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0], [1, 0, 0], mat, lvl, [aB, aB, ao, ao]);
    this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0], mat, lvl, [aB, aB, ao, ao]);
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], mat, lvl, [aB, aB, ao, ao]);
    this.quad([x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [0, 0, -1], mat, lvl, [aB, aB, ao, ao]);
    this.quad([x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1], [0, 1, 0], mat, lvl, ao);
    if (bottom) this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0], mat, lvl, ao * 0.5);
  }
  // 竖直圆柱 / 圆台（侧面 + 顶面）
  cyl(cx, cz, y0, y1, r0, r1, seg, mat, lvl, ao = 1, top = true) {
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2, am = (a0 + a1) / 2;
      this.quad([cx + Math.cos(a0) * r0, y0, cz + Math.sin(a0) * r0], [cx + Math.cos(a1) * r0, y0, cz + Math.sin(a1) * r0], [cx + Math.cos(a1) * r1, y1, cz + Math.sin(a1) * r1], [cx + Math.cos(a0) * r1, y1, cz + Math.sin(a0) * r1], [Math.cos(am), 0, Math.sin(am)], mat, lvl, [ao * 0.75, ao * 0.75, ao, ao]);
    }
    if (top) { const pts = []; for (let i = 0; i < seg; i++) { const a = (i / seg) * Math.PI * 2; pts.push([cx + Math.cos(a) * r1, cz + Math.sin(a) * r1]); } this.poly(pts, y1, true, mat, lvl, ao); }
  }
  // 尖顶（四棱锥或 n 棱锥）
  spire(cx, cz, y0, h, r, seg, mat, lvl) {
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2 + Math.PI / seg, a1 = ((i + 1) / seg) * Math.PI * 2 + Math.PI / seg, am = (a0 + a1) / 2;
      this.tri([cx + Math.cos(a0) * r, y0, cz + Math.sin(a0) * r], [cx + Math.cos(a1) * r, y0, cz + Math.sin(a1) * r], [cx, y0 + h, cz], [Math.cos(am), r / h, Math.sin(am)], mat, lvl, 1);
    }
  }
  // 立面上的斜撑：立面局部坐标 (u,v)→(u2,v2)，宽 w，凸出 dp
  brace(A, t, n2, u0, v0, u1, v1, w, off, dp, mat, lvl) {
    const du = u1 - u0, dv = v1 - v0, L = Math.hypot(du, dv), pu = (-dv / L) * w / 2, pv = (du / L) * w / 2;
    const P = (u, v, o) => [A[0] + t[0] * u + n2[0] * o, v, A[1] + t[1] * u + n2[1] * o];
    const c = [[u0 + pu, v0 + pv], [u1 + pu, v1 + pv], [u1 - pu, v1 - pv], [u0 - pu, v0 - pv]];
    const f = c.map(([u, v]) => P(u, v, off + dp)), b = c.map(([u, v]) => P(u, v, off));
    this.quad(f[0], f[1], f[2], f[3], [n2[0], 0, n2[1]], mat, lvl, 1);
    this.quad(b[0], b[1], f[1], f[0], null, mat, lvl, 0.8); this.quad(b[2], b[3], f[3], f[2], null, mat, lvl, 0.8);
  }
}

// ---------- 平面形状 ----------
export const shp = {
  rect: (w, d, x = 0, z = 0) => [[x - w / 2, z - d / 2], [x + w / 2, z - d / 2], [x + w / 2, z + d / 2], [x - w / 2, z + d / 2]],
  cham: (w, d, c) => [[-w / 2 + c, -d / 2], [w / 2 - c, -d / 2], [w / 2, -d / 2 + c], [w / 2, d / 2 - c], [w / 2 - c, d / 2], [-w / 2 + c, d / 2], [-w / 2, d / 2 - c], [-w / 2, -d / 2 + c]],
  notch: (w, d, c) => [[-w / 2 + c, -d / 2], [w / 2 - c, -d / 2], [w / 2 - c, -d / 2 + c], [w / 2, -d / 2 + c], [w / 2, d / 2 - c], [w / 2 - c, d / 2 - c], [w / 2 - c, d / 2], [-w / 2 + c, d / 2], [-w / 2 + c, d / 2 - c], [-w / 2, d / 2 - c], [-w / 2, -d / 2 + c], [-w / 2 + c, -d / 2 + c]],
  plus: (w, d, a, b) => [[-a / 2, -d / 2], [a / 2, -d / 2], [a / 2, -b / 2], [w / 2, -b / 2], [w / 2, b / 2], [a / 2, b / 2], [a / 2, d / 2], [-a / 2, d / 2], [-a / 2, b / 2], [-w / 2, b / 2], [-w / 2, -b / 2], [-a / 2, -b / 2]],
  ngon: (r, n, rot = 0) => Array.from({ length: n }, (_, i) => { const a = rot + (i / n) * Math.PI * 2; return [Math.cos(a) * r, Math.sin(a) * r]; }),
  lobe: (r, n, k, amp, rot = 0) => Array.from({ length: n }, (_, i) => { const a = rot + (i / n) * Math.PI * 2, rr = r * (1 - amp * Math.cos(k * (a - rot))); return [Math.cos(a) * rr, Math.sin(a) * rr]; }),
  inset: (pts, d) => { // 简单的凸多边形 / 星形内缩：沿顶点角平分线
    const n = pts.length, area = signedArea(pts), sg = area > 0 ? 1 : -1, out = [];
    for (let i = 0; i < n; i++) {
      const p = pts[i], a = pts[(i + n - 1) % n], b = pts[(i + 1) % n];
      const e0 = norm2([p[0] - a[0], p[1] - a[1]]), e1 = norm2([b[0] - p[0], b[1] - p[1]]);
      const n0 = [e0[1] * sg, -e0[0] * sg], n1 = [e1[1] * sg, -e1[0] * sg], m = norm2([n0[0] + n1[0], n0[1] + n1[1]]);
      const cs = m[0] * n0[0] + m[1] * n0[1], k = d / Math.max(0.35, cs);
      out.push([p[0] - m[0] * k, p[1] - m[1] * k]);
    }
    return out;
  },
  scale: (pts, sx, sz = sx) => pts.map(([x, z]) => [x * sx, z * sz]),
  rot: (pts, a) => pts.map(([x, z]) => [x * Math.cos(a) - z * Math.sin(a), x * Math.sin(a) + z * Math.cos(a)]),
  move: (pts, dx, dz) => pts.map(([x, z]) => [x + dx, z + dz]),
};
export function signedArea(p) { let s = 0; for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; s += a[0] * b[1] - b[0] * a[1]; } return s / 2; }
const norm2 = (v) => { const L = Math.hypot(v[0], v[1]) || 1; return [v[0] / L, v[1] / L]; };
function edges(pts) { const sg = signedArea(pts) > 0 ? 1 : -1, out = []; for (let i = 0; i < pts.length; i++) { const A = pts[i], B = pts[(i + 1) % pts.length], L = Math.hypot(B[0] - A[0], B[1] - A[1]); if (L < 0.05) continue; const t = [(B[0] - A[0]) / L, (B[1] - A[1]) / L]; out.push({ A, B, L, t, n: [t[1] * sg, -t[0] * sg] }); } return out; }

// ---------- 立面风格 ----------
// fh 层高，bay 开间，pw/pd 壁柱宽/凸出，bh/bd 层间带高/凸出，pe 每几开间一根壁柱（0=只有转角柱），be 每几层一条层间带
const ST = {
  deco:    { k: 'deco', fh: 3.9, bay: 1.7, pw: 0.42, pd: 0.55, bh: 1.0, bd: 0.22, pe: 1, be: 1, clad: MAT.STONE, glass: MAT.WIN },
  curtain: { k: 'curtain', fh: 4.0, bay: 1.5, pw: 0.12, pd: 0.28, bh: 0.16, bd: 0.2, pe: 1, be: 1, clad: MAT.METAL, glass: MAT.GLASS },
  grid:    { k: 'grid', fh: 3.6, bay: 3.0, pw: 0.45, pd: 0.85, bh: 0.55, bd: 0.8, pe: 1, be: 1, clad: MAT.CONC, glass: MAT.WIN },
  ribbon:  { k: 'ribbon', fh: 3.6, bay: 1.8, pw: 0.7, pd: 0.9, bh: 1.25, bd: 0.75, pe: 0, be: 1, clad: MAT.CONC, glass: MAT.WIN },
  punched: { k: 'punched', fh: 3.5, bay: 3.0, pw: 1.45, pd: 0.32, bh: 1.35, bd: 0.3, pe: 1, be: 1, clad: MAT.BRICK, glass: MAT.WIN },
  fins:    { k: 'fins', fh: 3.9, bay: 1.35, pw: 0.22, pd: 0.85, bh: 0.2, bd: 0.18, pe: 1, be: 1, clad: MAT.METAL, glass: MAT.GLASS },
  balcony: { k: 'balcony', fh: 2.9, bay: 3.2, pw: 1.4, pd: 0.25, bh: 0.22, bd: 0.2, pe: 1, be: 1, clad: MAT.TILE, glass: MAT.WIN, out: 1.15 },
  store:   { k: 'curtain', fh: 5.5, bay: 3.2, pw: 0.25, pd: 0.35, bh: 0.6, bd: 0.4, pe: 1, be: 1, clad: MAT.DARK, glass: MAT.GLASS },
  solid:   { k: 'solid', fh: 3.6, bay: 4, clad: MAT.SOLID },
  louver:  { k: 'louver', fh: 1.2, bay: 4, pw: 0.3, pd: 0.25, bh: 0.35, bd: 0.12, pe: 2, be: 1, clad: MAT.DARK, glass: MAT.DARK },
};
export function style(name, o = {}) { return { ...ST[name], ...o }; }

// 一面立面：真实的凹凸。玻璃（或窗洞）在后，壁柱和层间带在前
function facade(g, e, y0, y1, st, lod) {
  const { A, B, L, t, n } = e, sty = STY[st.k] || 0;
  const nb = Math.max(1, Math.round(L / st.bay)), bay = L / nb;
  const H = y1 - y0, nf = Math.max(1, Math.round(H / st.fh)), fh = H / nf;
  g.bay = bay; g.fh = fh; g.levelY = y0;
  // 沿外墙连续展开，同一层的拐角两侧不再亮起完全相同的一排窗。
  g.bayStart = e.bayStart ?? 0;
  const uOf = (u) => [A[0] + t[0] * u, A[1] + t[1] * u];
  if (lod > 0 || st.k === 'solid' || L < 2.2) { // 远处：平面立面，窗户由材质画出
    const mat = st.k === 'solid' ? st.clad : MAT.FACADE;
    g.wall(A, B, y0, y1, n, 0, mat, 0, y0 < 1 ? 0.55 : 0.9, 1, 0, L, sty); return;
  }
  const pd = st.pd, rec = Math.max(pd, st.bd + 0.02), pw = Math.min(st.pw, bay * 0.45), bd = Math.min(st.bd, pd * 0.94 - (pd === st.bd ? 0.05 : 0));
  const bandFront = st.out ? st.out : -rec + Math.max(0.05, bd), pierFront = -rec + pd;
  // 1 玻璃 / 窗洞（后退）
  g.wall(A, B, y0, y1, n, -rec, st.glass, 0, 0.72, 0.9, 0, L, sty);
  // 2 壁柱（含两端转角柱）
  for (let i = 0; i <= nb; i++) {
    const end = i === 0 || i === nb; if (!end && (st.pe === 0 || i % st.pe)) continue;
    const ua = i === 0 ? 0 : i === nb ? L - pw : i * bay - pw / 2, ub = ua + pw;
    const a = uOf(ua), b = uOf(ub), lv = end ? 0 : 1;
    g.wall(a, b, y0, y1, n, pierFront, st.clad, lv, y0 < 1 ? 0.6 : 0.95, 1, ua, ub, sty);
    // 柱侧面（转角外侧不画，被相邻立面盖住）
    const side = (p, sg) => g.quad([p[0] + n[0] * -rec, y0, p[1] + n[1] * -rec], [p[0] + n[0] * pierFront, y0, p[1] + n[1] * pierFront], [p[0] + n[0] * pierFront, y1, p[1] + n[1] * pierFront], [p[0] + n[0] * -rec, y1, p[1] + n[1] * -rec], [t[0] * sg, 0, t[1] * sg], st.clad, 1, [0.55, 0.85, 0.85, 0.55]);
    if (i !== 0) side(a, -1); if (i !== nb) side(b, 1);
  }
  // 3 层间带（窗下墙 / 楼板边 / 阳台）
  const ua = pw, ub = L - pw;
  for (let j = 0; j <= nf; j++) {
    if (j % st.be) continue;
    const yc = y0 + j * fh; let b0 = yc - st.bh * (st.out ? 0.5 : 0.35), b1 = yc + st.bh * (st.out ? 0.5 : 0.65);
    if (j === 0) b0 = y0; if (j === nf) b1 = y1; b0 = Math.max(y0, b0); b1 = Math.min(y1, b1); if (b1 - b0 < 0.05) continue;
    const a = uOf(ua), b = uOf(ub), lv = st.out ? 2 : 1, back = -rec;
    g.wall(a, b, b0, b1, n, bandFront, st.clad, lv, 0.85, 1, ua, ub, sty);
    if (j !== nf) g.quad([a[0] + n[0] * back, b1, a[1] + n[1] * back], [b[0] + n[0] * back, b1, b[1] + n[1] * back], [b[0] + n[0] * bandFront, b1, b[1] + n[1] * bandFront], [a[0] + n[0] * bandFront, b1, a[1] + n[1] * bandFront], [0, 1, 0], st.clad, lv, [0.6, 0.6, 0.95, 0.95]);
    if (j !== 0) g.quad([a[0] + n[0] * back, b0, a[1] + n[1] * back], [b[0] + n[0] * back, b0, b[1] + n[1] * back], [b[0] + n[0] * bandFront, b0, b[1] + n[1] * bandFront], [a[0] + n[0] * bandFront, b0, a[1] + n[1] * bandFront], [0, -1, 0], st.clad, lv, 0.45);
    if (st.out) { // 阳台两端
      for (const [p, sg] of [[a, -1], [b, 1]]) g.quad([p[0] + n[0] * back, b0, p[1] + n[1] * back], [p[0] + n[0] * bandFront, b0, p[1] + n[1] * bandFront], [p[0] + n[0] * bandFront, b1, p[1] + n[1] * bandFront], [p[0] + n[0] * back, b1, p[1] + n[1] * back], [t[0] * sg, 0, t[1] * sg], st.clad, lv, 0.8);
    }
  }
  // 阳台栏板、空调机（细部）
  if (st.out && lod === 0) {
    for (let j = 1; j < nf; j++) {
      const yc = y0 + j * fh + st.bh * 0.5;
      for (let i = 0; i < nb; i++) {
        if (((i * 7 + j * 13 + (g.seed * 97) | 0) % 5) === 0) { const c = uOf((i + 0.5) * bay); g.quad([c[0] - t[0] * 0.5 + n[0] * st.out, yc + 0.05, c[1] - t[1] * 0.5 + n[1] * st.out], [c[0] + t[0] * 0.5 + n[0] * st.out, yc + 0.05, c[1] + t[1] * 0.5 + n[1] * st.out], [c[0] + t[0] * 0.5 + n[0] * st.out, yc + 0.65, c[1] + t[1] * 0.5 + n[1] * st.out], [c[0] - t[0] * 0.5 + n[0] * st.out, yc + 0.65, c[1] - t[1] * 0.5 + n[1] * st.out], [n[0], 0, n[1]], MAT.PANEL, 3, 0.9); }
      }
    }
  }
}

// 屋顶：屋面 + 女儿墙
function roof(g, pts, y, lod, mat = MAT.CONC, parapet = 1.1) {
  g.poly(pts, y, true, mat, 0, 0.8);
  if (lod > 1 || parapet <= 0) return;
  for (const e of edges(pts)) {
    const { A, B, n, L } = e;
    g.wall(A, B, y, y + parapet, n, 0, MAT.CONC, 2, 1, 1, 0, L);
    if (lod === 0) {
      g.wall(A, B, y, y + parapet, [-n[0], -n[1]], 0.28, MAT.CONC, 2, 0.5, 0.9);
      g.quad([A[0], y + parapet, A[1]], [B[0], y + parapet, B[1]], [B[0] - n[0] * 0.28, y + parapet, B[1] - n[1] * 0.28], [A[0] - n[0] * 0.28, y + parapet, A[1] - n[1] * 0.28], [0, 1, 0], MAT.CONC, 2, 1);
    }
  }
}

// 每面墙在真实的开间、楼层中无放回地抽样。考虑商铺层高度、退台和近处的幕墙进深。
// 临时标记只在这面墙生成时有效，复用同一块空间。
let sampled = new Uint8Array(4096);
function windows(ctx, e, y0, y1, st, base) {
  const { parts, lod, R } = ctx;
  const shop = base && lod === 0 && y1 - y0 > 12 && e.L > 8 ? (base.h || 6) : 0;
  const n = Math.max(1, Math.round(e.L / st.bay)), nf = Math.max(1, Math.round((y1 - y0 - shop) / st.fh));
  const fh = (y1 - y0 - shop) / nf;
  const cells = nf * n;
  const k = Math.min(cells, Math.round(e.L * (y1 - y0 - shop) * parts.dens));
  if (!k) return;
  if (sampled.length < cells) sampled = new Uint8Array(cells * 2);
  sampled.fill(0, 0, cells);
  const inset = lod === 0 && st.pd && e.L >= 2.2 ? Math.max(st.pd, st.bd + 0.02) : 0;
  for (let i = 0; i < k; i++) {
    let index = Math.floor(R() * n) + n * Math.floor(R() * nf);
    while (sampled[index]) index = (index + 1) % cells;
    sampled[index] = 1;
    const u = (index % n + 0.5) * e.L / n;
    const y = y0 + shop + (Math.floor(index / n) + 0.5) * fh;
    if (y < (ctx.plinth ?? 0)) continue;
    parts.add(e.A[0] + e.t[0] * u - e.n[0] * inset, y, e.A[1] + e.t[1] * u - e.n[1] * inset);
  }
}

// 一个体块层：立面 + 屋顶（+ 悬挑时的底面）
export function tier(g, ctx, pts, y0, y1, st, o = {}) {
  if (y1 <= y0) return;
  const lod = ctx.lod;
  const es = edges(pts);
  let bays = 0;
  for (const e of es) {
    e.bayStart = bays;
    bays += Math.max(1, Math.round(e.L / st.bay));
    if (o.base && lod === 0 && y1 - y0 > 12 && e.L > 8) { // 底层：沿街店面 / 门厅
      const gh = o.base.h || 6;
      if (o.base.k === 'pilotis') pilotis(g, e, y0, y0 + gh, st);
      else { facade(g, e, y0, y0 + gh, style('store'), lod); if (e.L > 14 && o.base.canopy !== false) canopy(g, e, y0 + gh - 1.2); }
      facade(g, e, y0 + gh, y1, st, lod);
    } else facade(g, e, y0, y1, st, lod);
  }
  if (!o.noRoof) roof(g, pts, y1, lod, o.roofMat, o.parapet ?? (lod === 0 ? 1.1 : 0));
  if (o.under) g.poly(pts, y0, false, st.clad === MAT.GLASS ? MAT.METAL : st.clad, 0, 0.35);
  // 线框：转角、屋顶，加上一层层的楼板线。线框阶段的城市就是靠这些白绿色的线读出体量的（Matrix 式的线条城市），
  // 所以近处每两层一道、中景每三层、远景每六层；太稀就只剩几个空盒子。
  if (ctx.lines && st.k !== 'louver' && y1 - y0 > 4) {
    const L = ctx.lines, every = lod === 0 ? 2 : lod === 1 ? 3 : 6;
    const fh = (y1 - y0) / Math.max(1, Math.round((y1 - y0) / st.fh));
    for (const e of es) {
      if (e.L >= 6 || es.length <= 4) L.seg(e.A, y0, e.A, y1);
      L.seg(e.A, y1, e.B, y1);
      if (every && e.L > 6) for (let y = y0 + fh * every; y < y1 - 0.5; y += fh * every) L.seg(e.A, y, e.B, y);
    }
  }
  if (ctx.parts && st.k !== 'louver') for (const e of es) windows(ctx, e, y0, y1, st, o.base);
}
function pilotis(g, e, y0, y1, st) { // 底层架空：后退的玻璃门厅 + 一排柱子 + 顶板底面
  const { A, B, L, t, n } = e, back = 3.2, nb = Math.max(1, Math.round(L / 7.5)), bay = L / nb;
  g.wall(A, B, y0, y1, n, -back, MAT.GLASS, 1, 0.5, 0.7, 0, L, STY.curtain);
  const a = A, b = B;
  g.quad([a[0], y1, a[1]], [b[0], y1, b[1]], [b[0] - n[0] * back, y1, b[1] - n[1] * back], [a[0] - n[0] * back, y1, a[1] - n[1] * back], [0, -1, 0], MAT.CONC, 0, 0.35);
  for (let i = 0; i <= nb; i++) { const u = Math.min(L - 0.45, Math.max(0.45, i * bay)), c = [A[0] + t[0] * u - n[0] * 0.45, A[1] + t[1] * u - n[1] * 0.45]; colBox(g, c, t, n, 0.85, y0, y1, MAT.CONC, 1); }
}
function colBox(g, c, t, n, w, y0, y1, mat, lvl) { // 立面坐标系里的方柱
  const h = w / 2, P = (a, b) => [c[0] + t[0] * a + n[0] * b, c[1] + t[1] * a + n[1] * b];
  const p = [P(-h, -h), P(h, -h), P(h, h), P(-h, h)], ns = [[-n[0], -n[1]], [t[0], t[1]], [n[0], n[1]], [-t[0], -t[1]]];
  for (let i = 0; i < 4; i++) { const A = p[i], B = p[(i + 1) % 4]; g.wall(A, B, y0, y1, ns[i], 0, mat, lvl, 0.6, 1); }
}
function canopy(g, e, y) { // 入口雨棚
  const { A, t, n, L } = e, w = Math.min(14, L * 0.45), u0 = L / 2 - w / 2, d = 2.6;
  const p = (u, o) => [A[0] + t[0] * u + n[0] * o, A[1] + t[1] * u + n[1] * o];
  const a = p(u0, 0), b = p(u0 + w, 0), c = p(u0 + w, d), dd = p(u0, d);
  g.quad([a[0], y + 0.45, a[1]], [b[0], y + 0.45, b[1]], [c[0], y + 0.45, c[1]], [dd[0], y + 0.45, dd[1]], [0, 1, 0], MAT.METAL, 2, 1);
  g.quad([a[0], y, a[1]], [b[0], y, b[1]], [c[0], y, c[1]], [dd[0], y, dd[1]], [0, -1, 0], MAT.METAL, 2, 0.5);
  g.wall(dd, c, y, y + 0.45, n, 0, MAT.METAL, 2, 1, 1);
  g.wall(a, dd, y, y + 0.45, [-t[0], -t[1]], 0, MAT.METAL, 2); g.wall(c, b, y, y + 0.45, [t[0], t[1]], 0, MAT.METAL, 2);
}

// ---------- 屋顶设备 ----------
// 设备落在屋面上。机房、风管、水箱按分区排布，不往已有的设备层上再套一个方盒。
function equipment(g, ctx, pts, y, k = 1) {
  if (ctx.lod > 1) return;
  const R = ctx.roofR ?? ctx.R, density = (ctx.roof ?? 1) * k;
  if (R() >= 0.76 * density) return;
  const bb = bbox(pts), w = bb[2] - bb[0], d = bb[3] - bb[1];
  const cx = (bb[0] + bb[2]) / 2, cz = (bb[1] + bb[3]) / 2;
  if (w < 12 || d < 11) return;
  const near = ctx.lod === 0, sign = R() < 0.5 ? -1 : 1;
  if (k > 1 && near && R() < 0.58) {
    // 老城区的铆接水箱。
    const x = cx - w * 0.21, r = Math.min(w * 0.12, 2.15);
    for (const a of [-1,1]) for (const b of [-1,1]) {
      g.box(x + a * r * 0.59, y, cz + b * r * 0.59, 0.18, 1.86, 0.18, MAT.DARK, 3);
    }
    g.cyl(x, cz, y + 1.83, y + 4.8, r, r, 12, MAT.PANEL, 2);
    g.spire(x, cz, y + 4.8, 0.92, r * 1.06, 12, MAT.METAL, 3);
  } else {
    // 检修单元，窄向与楼身平行。两侧格栅和上部溢水檐分出厚度。
    const mw = Math.min(12.6, w * 0.46), md = Math.min(5.2, d * 0.26);
    const x = cx - w * 0.12, z = cz + sign * d * 0.17, mh = 1.8 + 1.55 * R();
    g.box(x, y, z, mw, mh, md, MAT.PANEL, 2);
    g.box(x, y + mh, z, mw + 0.44, 0.22, md + 0.44, MAT.METAL, 3);
    if (near) {
      for (const s of [-1,1]) {
        const vz = z + s * (md * 0.5 + 0.02);
        g.wall([x - mw * 0.4, vz], [x + mw * 0.4, vz], y + 0.38, y + mh - 0.22, [0, s], 0, MAT.DARK, 3);
        for (let hh = 0.46; hh < mh - 0.22; hh += 0.25) {
          g.box(x, y + hh, vz, mw * 0.825, 0.085, 0.16, MAT.METAL, 3);
        }
      }
    }
  }
  // 风机机列。每台出风口都有收边和内凹风井，较远时只保留轮廓。
  if (R() < 0.73 * density) {
    const n = Math.min(near ? 4 : 2, Math.floor(w / 6)), z = cz - sign * d * 0.19;
    const radius = Math.min(d * 0.09, 1.3), step = 2.52 * radius;
    g.box(cx, y, z, step * n, 0.65, radius * 2.24, MAT.CONC, 3);
    for (let i = 0; i < n; i++) {
      const x = cx + (i - (n - 1) * 0.5) * step;
      g.cyl(x, z, y + 0.65, y + 1.89, radius, radius * 0.76, 8, MAT.PANEL, 3, 0.75, false);
      if (near) {
        g.cyl(x, z, y + 1.89, y + 2.37, radius * 0.76, radius * 0.9, 8, MAT.METAL, 3, 1, false);
        g.cyl(x, z, y + 2.37, y + 2.34, radius * 0.9, radius * 0.73, 8, MAT.METAL, 3, 1, false);
      }
      const center = shp.move(shp.ngon(radius * 0.76, 8), x, z);
      g.poly(center, y + 1.89, true, MAT.VOID, 3, 0.3);
    }
    g.box(cx + step * n / 2 - radius, y, cz, 0.86, 0.73, 0.38 * d, MAT.PANEL, 3);
  }
  if (R() < 0.2 * density) {
    const x = cx + w * 0.29, z = cz + sign * d * 0.1, h = 3 + R() * 8;
    g.box(x, y, z, 0.25, h, 0.25, MAT.METAL, 3);
    g.box(x, y + h * 0.82, z, 1.46, 0.14, 0.14, MAT.METAL, 3);
  }
}
function bbox(pts) { let a = 1e9, b = 1e9, c = -1e9, d = -1e9; for (const [x, z] of pts) { a = Math.min(a, x); b = Math.min(b, z); c = Math.max(c, x); d = Math.max(d, z); } return [a, b, c, d]; }

// ---------- 楼型 ----------
// 每个函数在局部坐标（地块中心为原点）里造一栋楼。w、d 是地块可用宽深，h 是目标高度
const pick = (R, arr) => arr[(R() * arr.length) | 0];

// 1 纽约装饰艺术：满铺裙楼，逐级退台，竖向壁柱，顶部阶梯冠 + 尖塔
function deco(g, ctx, w, d, h) {
  const R = ctx.R, st = style('deco', { clad: R() < 0.3 ? MAT.BRICK : MAT.STONE });
  const ph = Math.min(h * 0.22, 18 + R() * 20); let pts = R() < 0.4 ? shp.cham(w, d, Math.min(w, d) * 0.12) : shp.rect(w, d);
  tier(g, ctx, pts, 0, ph, st, { base: { h: 6.5 } });
  let y = ph, cw = w * 0.82, cd = d * 0.82; const steps = [0.5, 0.72, 0.86, 0.94];
  for (let i = 0; i < steps.length && cw > 10 && cd > 10; i++) {
    const y1 = Math.max(y + 8, h * steps[i]); pts = i < 2 && R() < 0.5 ? shp.notch(cw, cd, Math.min(cw, cd) * 0.14) : shp.rect(cw, cd);
    tier(g, ctx, pts, y, y1, st, { parapet: 1.4 }); y = y1; cw *= 0.78 + R() * 0.08; cd *= 0.78 + R() * 0.08;
  }
  // 冠：两三级小台 + 尖塔
  for (let i = 0; i < 2; i++) { const s = 1 - i * 0.3; tier(g, ctx, shp.rect(cw * s, cd * s), y, y + 5, style('deco', { clad: MAT.STONE }), { parapet: 0 }); y += 5; }
  if (R() < 0.29 && h > 102) g.spire(0, 0, y, 7 + R() * 12, Math.min(cw, cd) * 0.22, 4, MAT.METAL, 1);
  return y;
}
// 2 现代主义玻璃板楼：底层架空门厅，玻璃幕墙 + 竖框，顶部设备层
function slab(g, ctx, w, d, h) {
  const R = ctx.R, st = style(R() < 0.5 ? 'curtain' : 'fins'), pts = shp.rect(w, d);
  tier(g, ctx, pts, 0, h, st, { base: { k: 'pilotis', h: 7.5 }, parapet: 0.6 });
  // 外层的断续支撑肋成为天际线，取代重复的独立机房。
  if (ctx.lod === 1 && w > 18) {
    const n = Math.max(2, Math.round(w / 9));
    for (const s of [-1,1]) for (let i = 0; i <= n; i++) {
      const x = (i / n - 0.5) * (w - 1.24);
      g.box(x, 0, s * (d * 0.5 + 0.28), 0.62, h + 1.9, 0.63, MAT.METAL, 1);
    }
  }
  equipment(g, ctx, pts, h, 0.9);
  return h + 1.9;
}
// 3 粗野主义：深格子混凝土立面，上部悬挑，侧面独立交通核
function brutal(g, ctx, w, d, h) {
  const R = ctx.R, st = style(R() < 0.55 ? 'grid' : 'ribbon'), y1 = h * (0.5 + R() * 0.15), ov = Math.min(2.5 + R() * 2, Math.min(w,d) * 0.23);
  const low = shp.rect(w - ov * 2, d - ov * 2), up = shp.rect(w, d);
  tier(g, ctx, low, 0, y1, st, { base: { h: 6, canopy: false } });
  tier(g, ctx, up, y1, h, st, { under: true, parapet: 1.6 });
  // 交通核：无窗混凝土塔，高出屋面
  const cw = Math.min(8, w * 0.18); for (const sx of R() < 0.5 ? [-1] : [-1, 1]) tier(g, ctx, shp.rect(cw, cw, sx * (w / 2 - cw / 2 + 0.32), 0), 0, h + 6, style('solid'), { parapet: 0 });
  equipment(g, ctx, shp.rect(w * 0.6, d * 0.6), h, 0.6);
  return h + 6;
}
// 4 香港住宅：裙楼 + 十字形塔楼，每层阳台，屋顶水箱和构架
function hkres(g, ctx, w, d, h) {
  const R = ctx.R, ph = 14 + R() * 10, pod = shp.rect(w, d);
  tier(g, ctx, pod, 0, ph, style(R() < 0.5 ? 'curtain' : 'punched', { clad: MAT.TILE }), { base: { h: 5.5 } });
  const n = w > 52 && R() < 0.6 ? 2 : 1, tw = Math.min(n === 2 ? w / 2 - 3 : w - 4, 32), td = Math.min(d - 4, 32);
  let top = h;
  for (let i = 0; i < n; i++) {
    const cx = n === 2 ? (i ? 1 : -1) * (w / 4) : 0, th = h * (n === 2 && i ? 0.92 : 1);
    const pts = shp.move(shp.plus(tw, td, tw * 0.46, td * 0.46), cx, 0);
    tier(g, ctx, pts, ph, th, style('balcony', { clad: R() < 0.5 ? MAT.TILE : MAT.CONC }), { parapet: 1.2 });
    if (ctx.lod < 2 && ctx.roofR() < 0.57 * ctx.roof) {
      // 屋顶的开敞构架只沿十字形中央交通核布置。
      for (const a of [-1,1]) {
        for (const b of [-1,1]) g.box(cx + a * tw * 0.18, th, b * td * 0.18, 0.44, 3.6, 0.44, MAT.CONC, 3);
        g.box(cx, th + 3.6, a * td * 0.18, tw * 0.36 + 0.44, 0.35, 0.5, MAT.PANEL, 3);
        g.box(cx + a * tw * 0.18, th + 3.6, 0, 0.44, 0.35, td * 0.36 - 0.44, MAT.PANEL, 3);
      }
      top = Math.max(top, th + 3.95);
    }
  }
  return top;
}
// 5 结构表现主义：两端成对巨柱，楼层“挂”在桁架上，外露斜撑
function hsbc(g, ctx, w, d, h) {
  const R = ctx.R, st = style('curtain', { fh: 4.2 }), mw = 3.2, core = shp.rect(w - mw * 2 - 1, d);
  tier(g, ctx, core, 7, h, st, { base: { k: 'pilotis', h: 6 }, parapet: 0, under: true });
  const ys = []; for (let y = 7 + (h - 7) * 0.22; y < h - 8; y += (h - 7) * 0.24) ys.push(y);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) { const c = [sx * (w / 2 - mw / 2), sz * (d / 2 - mw / 2)]; tier(g, { ...ctx, parts: null }, shp.rect(mw, mw, c[0], c[1]), 0, h + 10, style('solid', { clad: MAT.METAL }), { parapet: 0, roofMat: MAT.METAL }); }
  // 桁架：长立面上的“衣架”斜撑 + 横梁
  if (ctx.lod < 2) for (const y of ys) for (const sz of [-1, 1]) {
    const A = [-w / 2 + mw, sz * d / 2], t = [1, 0], n = [0, sz], L = w - mw * 2;
    g.brace(A, t, n, 0, y + 6, L / 2, y, 1.0, 0.05, 0.8, MAT.METAL, 1); g.brace(A, t, n, L, y + 6, L / 2, y, 1.0, 0.05, 0.8, MAT.METAL, 1);
    g.brace(A, t, n, 0, y + 6.3, L, y + 6.3, 1.2, 0.05, 0.9, MAT.METAL, 1);
  }
  equipment(g, ctx, core, h, 0.4);
  return h + 10;
}
// 6 扭转超高层：圆角三角平面逐段旋转、收分，段间是深色设备层
function twist(g, ctx, w, d, h) {
  const R = ctx.R, r = Math.min(w, d) * 0.48, segs = Math.max(4, Math.round(h / 45)), lobes = R() < 0.5 ? 3 : 4, rot0 = R() * Math.PI;
  const n = ctx.lod === 0 ? 30 : ctx.lod === 1 ? 15 : 9; let y = 0;
  tier(g, ctx, shp.rect(w, d), 0, 12, style('curtain', { fh: 6 }), { base: { k: 'pilotis', h: 6 } });
  y = 12;
  for (let i = 0; i < segs; i++) {
    const f = i / segs, rr = r * (1 - 0.32 * f), y1 = 12 + ((h - 12) * (i + 1)) / segs - 4;
    const pts = shp.lobe(rr, n, lobes, 0.12, rot0 + f * 1.2);
    tier(g, ctx, pts, y, y1, style('curtain', { bay: 2.2 }), { parapet: 0, noRoof: i < segs - 1 });
    const pm = shp.inset(pts, 0.8); tier(g, { ...ctx, parts: null }, pm, y1, y1 + 4, style('louver'), { parapet: 0, noRoof: i < segs - 1 }); y = y1 + 4;
  }
  // 顶冠：斜切的环形框
  const top = shp.lobe(r * 0.68, n, lobes, 0.12, rot0 + 1.2);
  tier(g, ctx, top, y, y + 14, style('fins', { bay: 2.5 }), { parapet: 0 });
  return y + 14;
}
// 7 三角棱柱塔（中银式）：四个三角形体块逐级升高，立面巨型 X 撑
function prism(g, ctx, w, d, h) {
  const R = ctx.R, s = Math.min(w, d) * 0.92, hs = [0.55, 0.72, 0.86, 1].map((k) => k * h);
  tier(g, ctx, shp.rect(s + 8, s + 8), 0, 14, style('deco', { clad: MAT.STONE, fh: 4.5 }), { base: { h: 6 } });
  const c = [[-s / 2, -s / 2], [s / 2, -s / 2], [s / 2, s / 2], [-s / 2, s / 2]];
  for (let i = 0; i < 4; i++) {
    const tri = [c[i], c[(i + 1) % 4], [0, 0]], top = hs[i];
    tier(g, ctx, tri, 14, top, style('curtain', { bay: 2 }), { noRoof: true, parapet: 0 });
    // 斜屋面：从外边升到中心
    const yE = top - s * 0.35, A = c[i], B = c[(i + 1) % 4];
    g.tri([A[0], yE, A[1]], [B[0], yE, B[1]], [0, top, 0], [ (A[0] + B[0]) / 2, 1, (A[1] + B[1]) / 2], MAT.GLASS, 0, 0.9);
    // 外立面 X 撑
    if (ctx.lod < 2) { const L = s, t = [(B[0] - A[0]) / L, (B[1] - A[1]) / L], n = [t[1], -t[0]]; const nn = (A[0] + B[0]) * n[0] + (A[1] + B[1]) * n[1] > 0 ? n : [-n[0], -n[1]];
      for (let y = 14; y < yE - 20; y += L * 0.9) { const y2 = Math.min(yE, y + L * 0.9); g.brace(A, t, nn, 0, y, L, y2, 1.6, 0.05, 0.7, MAT.METAL, 1); g.brace(A, t, nn, L, y, 0, y2, 1.6, 0.05, 0.7, MAT.METAL, 1); } }
  }
  g.box(s * 0.1, h, 0, 0.8, 28, 0.8, MAT.METAL, 2); g.box(-s * 0.1, h, 0, 0.8, 22, 0.8, MAT.METAL, 2);
  return h + 28;
}
// 8 东京混合小楼：窄，层数不一，外挂楼梯、竖向招牌架、屋顶广告构架
function tokyo(g, ctx, w, d, h) {
  const R = ctx.R, st = style(pick(R, ['punched', 'curtain', 'ribbon', 'balcony']), { clad: pick(R, [MAT.TILE, MAT.CONC, MAT.PANEL, MAT.METAL]), bay: 2.4 + R() * 1.4, fh: 3.3 });
  const pts = shp.rect(w, d); tier(g, ctx, pts, 0, h, st, { base: { h: 4.5, canopy: R() < 0.5 }, parapet: 1.0 });
  if (ctx.lod === 0) {
    // 外挂楼梯：每层平台 + 斜梯 + 竖杆
    if (R() < 0.6 && h > 12) { const x = w / 2 + 1.4, z0 = -d / 4; for (let y = 4.5; y < h; y += 3.3) { g.box(x, y, z0, 2.4, 0.18, 3.6, MAT.METAL, 2, 0.8, true); g.box(x, y + 0.18, z0 + 1.7, 2.4, 1.0, 0.06, MAT.METAL, 3); } g.box(x + 1.15, 4.5, z0 - 1.75, 0.12, h - 4.5, 0.12, MAT.METAL, 3); g.box(x + 1.15, 4.5, z0 + 1.75, 0.12, h - 4.5, 0.12, MAT.METAL, 3); }
    // 竖向招牌架
    if (R() < 0.7) { const u = (R() - 0.5) * w * 0.6; g.box(u, 5, d / 2 + 0.6, 1.2, Math.min(h - 6, 12 + R() * 10), 0.35, MAT.PANEL, 3, 1, true); }
    // 屋顶广告构架
    if (R() < 0.35) { const bw = w * 0.8; for (const sx of [-1, 1]) g.box(sx * bw / 2, h, -d / 4, 0.3, 7, 0.3, MAT.METAL, 3); g.box(0, h + 3.5, -d / 4, bw, 3.5, 0.25, MAT.PANEL, 2, 1, true); }
  }
  equipment(g, ctx, pts, h, 0.6);
  return h + 6;
}
// 9 战前砖砌阁楼楼：窗洞、檐口、正面消防梯、屋顶木水箱
function loft(g, ctx, w, d, h) {
  const R = ctx.R, st = style('punched', { clad: R() < 0.7 ? MAT.BRICK : MAT.STONE, bay: 2.8 + R() * 0.8 }), pts = shp.rect(w, d);
  tier(g, ctx, pts, 0, h, st, { base: { h: 5, canopy: false }, parapet: 0.9 });
  if (ctx.lod < 2) { // 檐口：一圈挑出的线脚
    for (const e of edges(pts)) { const { A, B, n } = e; g.wall(A, B, h - 1.4, h - 0.4, n, 0.7, MAT.STONE, 1, 1, 1); g.quad([A[0], h - 1.4, A[1]], [B[0], h - 1.4, B[1]], [B[0] + n[0] * 0.7, h - 1.4, B[1] + n[1] * 0.7], [A[0] + n[0] * 0.7, h - 1.4, A[1] + n[1] * 0.7], [0, -1, 0], MAT.STONE, 1, 0.4); g.quad([A[0], h - 0.4, A[1]], [B[0], h - 0.4, B[1]], [B[0] + n[0] * 0.7, h - 0.4, B[1] + n[1] * 0.7], [A[0] + n[0] * 0.7, h - 0.4, A[1] + n[1] * 0.7], [0, 1, 0], MAT.STONE, 1, 1); }
  }
  if (ctx.lod === 0 && R() < 0.8 && h > 14) { // 消防梯（正面 = +z）
    const fw = Math.min(w * 0.5, 9), z = d / 2 + 0.75;
    for (let y = 8.5; y < h - 2; y += st.fh) { g.box(0, y, z, fw, 0.12, 1.5, MAT.DARK, 2, 0.8, true); g.box(0, y + 0.12, z + 0.72, fw, 0.9, 0.05, MAT.DARK, 3); g.brace([-fw / 2, d / 2], [1, 0], [0, 1], fw * 0.1, y - st.fh + 0.2, fw * 0.6, y, 0.6, 0.2, 0.06, MAT.DARK, 3); }
  }
  equipment(g, ctx, pts, h, 1.4);
  return h + 5;
}
// 10 圆柱塔：每层一圈挑出的阳台
function cylinder(g, ctx, w, d, h) {
  const R = ctx.R, r = Math.min(w, d) * 0.46, n = ctx.lod === 0 ? 24 : 14, pts = shp.ngon(r, n, R());
  tier(g, ctx, shp.rect(w, d), 0, 10, style('curtain'), { base: { h: 5 } });
  tier(g, ctx, pts, 10, h, style(R() < 0.6 ? 'balcony' : 'curtain', { clad: MAT.CONC, bay: (2 * Math.PI * r) / n }), { parapet: 1.2 });
  if (ctx.lod < 2 && ctx.roofR() < ctx.roof * 0.58) {
    const crown = shp.ngon(r * 0.72, n, 0);
    tier(g, { ...ctx, lod: 1 }, crown, h, h + 3.8, style('louver'), { parapet: 0 });
    return h + 3.8;
  }
  return h;
}
// 11 双塔 + 空中连廊
function twin(g, ctx, w, d, h) {
  const R = ctx.R, ph = 18, pod = shp.rect(w, d); tier(g, ctx, pod, 0, ph, style('curtain', { fh: 4.5 }), { base: { h: 7 } });
  const tw = w * 0.36, td = d * 0.7, st = style(R() < 0.5 ? 'fins' : 'curtain'), yb = h * (0.55 + R() * 0.1);
  for (const sx of [-1, 1]) { const pts = shp.cham(tw, td, tw * 0.15).map(([x, z]) => [x + sx * (w / 2 - tw / 2 - 1), z]); tier(g, ctx, pts, ph, h * (sx > 0 ? 1 : 0.94), st, { parapet: 1 }); equipment(g, ctx, pts, h * (sx > 0 ? 1 : 0.94), 0.3); }
  const gap = w - tw * 2 - 2; tier(g, ctx, shp.rect(gap + 2, 9), yb, yb + 8, style('curtain', { fh: 4 }), { under: true, parapet: 0 });
  return h + 6;
}
// 12 复古未来主义胶囊塔：混凝土芯筒外挂方盒舱体
function capsule(g, ctx, w, d, h) {
  const R = ctx.R, cw = Math.min(w, d) * 0.3;
  tier(g, ctx, shp.rect(w * 0.8, d * 0.8), 0, 8, style('curtain'), { base: { h: 4 } });
  const cores = [[-cw * 0.7, 0], [cw * 0.7, 0]];
  for (const [x, z] of cores) tier(g, { ...ctx, parts: null }, shp.rect(cw, cw, x, z), 8, h + 4, style('solid'), { parapet: 0 });
  if (ctx.lod < 2) for (let y = 8; y < h; y += 2.6) for (const [x, z] of cores) for (let k = 0; k < 4; k++) {
    if (R() < 0.25) continue; const a = (k * Math.PI) / 2, cs = Math.cos(a), sn = Math.sin(a), o = cw / 2 + 1.25, sx = Math.abs(cs) > 0.5 ? 2.5 : 4, sz = Math.abs(cs) > 0.5 ? 4 : 2.5;
    g.box(x + cs * o + (R() - 0.5) * 0.6, y, z + sn * o + (R() - 0.5) * 0.6, sx, 2.4, sz, MAT.PANEL, 1, 0.9, true);
  }
  return h + 4;
}
// 13 现代办公塔：切角或凹角平面，竖向遮阳鳍片或幕墙，顶部鳍片冠
function office(g, ctx, w, d, h) {
  const R = ctx.R, f = R(), pts = f < 0.35 ? shp.cham(w, d, Math.min(w, d) * 0.15) : f < 0.65 ? shp.notch(w, d, Math.min(w, d) * 0.12) : shp.rect(w, d);
  const st = style(pick(R, ['curtain', 'fins', 'fins', 'grid']), { clad: R() < 0.5 ? MAT.METAL : MAT.CONC });
  const y1 = R() < 0.5 ? h * 0.82 : h;
  tier(g, ctx, pts, 0, y1, st, { base: { h: 7 }, parapet: 0.8 });
  const top = y1 < h ? shp.inset(pts, Math.min(w, d) * 0.12) : pts;
  if (y1 < h) tier(g, ctx, top, y1, h, st, { parapet: 0.8 });
  // 转角处延续外墙支撑，折成一段有节奏的屋顶边沿。
  if (ctx.lod < 2 && R() < 0.56) {
    for (const { A, L, t, n } of edges(top)) {
      if (L < 6) continue;
      const k = Math.ceil(L / 6.4);
      for (let i = 0; i < k; i++) {
        const u = (i + 0.5) * L / k;
        const x = A[0] + t[0] * u, z = A[1] + t[1] * u;
        const y = h + 1.15 + Math.abs(1 - 2 * u / L) * 2.3;
        g.wall([x - t[0] * 0.22, z - t[1] * 0.22], [x + t[0] * 0.22, z + t[1] * 0.22], 2, y, n, 0.72, MAT.TILE, 1, 0.5, 1);
        g.wall([x,z], [x + n[0] * 0.72, z + n[1] * 0.72], 2, y, t, 0, MAT.PANEL, 1, 0.4, 0.85);
      }
    }
  }
  equipment(g, ctx, top, h, 0.88);
  return h + 3.5;
}
// 14 中层街坊楼（填充）
function midrise(g, ctx, w, d, h) {
  const R = ctx.R, st = style(pick(R, ['punched', 'ribbon', 'grid', 'curtain', 'punched']), { clad: pick(R, [MAT.CONC, MAT.BRICK, MAT.STONE, MAT.TILE]) });
  const f = R();
  if (f < 0.3 && w > 22) { // 高低两段：沿街一侧更高，形成错落
    const s = 0.4 + R() * 0.2, wa = w * s, hb = Math.max(9, h * (0.55 + R() * 0.25)), st2 = { ...st, clad: pick(R, [MAT.CONC, MAT.BRICK, MAT.STONE]) };
    tier(g, ctx, shp.rect(wa, d, -w / 2 + wa / 2, 0), 0, h, st, { base: { h: 5 }, parapet: 1 });
    tier(g, ctx, shp.rect(w - wa, d, wa / 2, 0), 0, hb, st2, { base: { h: 5, canopy: R() < 0.5 }, parapet: 1 });
    equipment(g, ctx, shp.rect(wa, d, -w / 2 + wa / 2, 0), h, 0.9); return h + 4;
  }
  const pts = shp.rect(w, d); tier(g, ctx, pts, 0, h, st, { base: { h: 5, canopy: R() < 0.4 }, parapet: 1 });
  const terrace = f > 0.65 && w > 16;
  const top = terrace ? shp.rect(w * 0.7, d * 0.7, 0, -d * 0.1) : pts;
  const th = terrace ? h + 3.6 * (1 + Math.floor(R() * 2)) : h;
  if (terrace) tier(g, ctx, top, h, th, st, { parapet: 0.8 });
  equipment(g, ctx, top, th, 0.9);
  return th;
}
export const TYPES = { deco, slab, brutal, hkres, hsbc, twist, prism, tokyo, loft, cylinder, twin, capsule, office, midrise };
export { edges, bbox };
