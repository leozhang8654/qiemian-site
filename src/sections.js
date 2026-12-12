// 切面目录：七个切片的内容映射与 2D 画法（3D 原型与文档卡片共用）
// 坐标系：侧视剖面，z 向右（少年面朝方向），y 向上，单位米。画框 1.7 × 1.7。
export const FRAME = { z0: -0.75, y1: 1.65, size: 1.7 };

export const SECTIONS = [
  { id: 'mech', no: '01', name: '机械', topic: '工具', sub: 'AI · 3D 打印 · 想法能力资源', hue: '#ff9b4a' },
  { id: 'ink', no: '02', name: '墨与点', topic: '嵌', sub: '我写的神话 ·「·」', hue: '#f2d29a' },
  { id: 'neural', no: '03', name: '神经', topic: '关于我', sub: '沉默与文字 · 思想的多个版本', hue: '#c38bff' },
  { id: 'light', no: '04', name: '光之体', topic: '感知', sub: '唯心主义 · 一切来自感知', hue: '#7fe9ff' },
  { id: 'prism', no: '05', name: '棱镜', topic: '艺术', sub: 'AI 与创作', hue: '#ff5fb8' },
  { id: 'strata', no: '06', name: '地层', topic: '教育', sub: '被塑形的，与裂开的', hue: '#d7b36a' },
  { id: 'print', no: '07', name: '蓝图', topic: '作品', sub: '游戏网站 · 3D 打印 ·《嵌》', hue: '#8fc4ff' },
];

// 人体与椅子的锚点（与 3D 几何一致）
export const AN = {
  head: [0.36, 0.95], brain: [0.35, 0.98], neck: [0.28, 0.9], chest: [0.1, 0.81], heart: [0.13, 0.78], belly: [-0.01, 0.71], pelvis: [-0.15, 0.48], shoulder: [0.21, 0.86], elbow: [0.11, 0.6], hand: [0.35, 0.68], knee: [0.23, 0.5], ankle: [0.28, 0.11], toe: [0.45, 0.1], chairTop: [-0.47, 0.92], seat: [-0.14, 0.4],
};

const P = (W, H) => (z, y) => [((z - FRAME.z0) / FRAME.size) * W, ((FRAME.y1 - y) / FRAME.size) * H];

let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

function glow(c, x, y, r, col, a = 1) {
  const g = c.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, col); g.addColorStop(1, 'rgba(0,0,0,0)');
  c.globalAlpha = a; c.fillStyle = g; c.beginPath(); c.arc(x, y, r, 0, 7); c.fill(); c.globalAlpha = 1;
}
function line(c, pts, w, col) {
  c.lineWidth = w; c.strokeStyle = col; c.lineCap = 'round'; c.lineJoin = 'round';
  c.beginPath(); pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); c.stroke();
}
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

// 侧视剪影（文档卡片里用作遮罩；3D 中改用真实切片投影）
export function profile(c, W, H) {
  const p = P(W, H), s = W / FRAME.size, A = (k) => p(...AN[k]);
  c.save(); c.fillStyle = c.strokeStyle = '#fff';
  const seg = (a, b, w) => line(c, [a, b], w * s, '#fff');
  line(c, [p(-0.36, 0.33), p(-0.42, 0.6), p(-0.47, 0.92)], 0.06 * s, '#fff');
  seg(p(-0.4, 0.36), p(0.15, 0.36), 0.07); line(c, [p(-0.3, 0.25), p(0.18, 0.25), p(0.2, 0.08), p(0.1, 0.01), p(-0.3, 0.01)], 0.027 * s, '#fff');
  seg(A('pelvis'), A('neck'), 0.3); seg(A('neck'), A('head'), 0.12);
  c.beginPath(); c.arc(...A('head'), 0.125 * s, 0, 7); c.fill();
  seg(A('pelvis'), A('knee'), 0.17); seg(A('knee'), A('ankle'), 0.12); seg(A('ankle'), A('toe'), 0.08);
  seg(A('shoulder'), A('elbow'), 0.09); seg(A('elbow'), A('hand'), 0.08);
  c.restore();
}

const painters = {
  light(c, W, H, p, s) {
    c.fillStyle = '#07041a'; c.fillRect(0, 0, W, H);
    glow(c, ...p(0.02, 0.95), 0.9 * s, 'rgba(90,40,160,.55)');
    c.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 260; i++) glow(c, rnd() * W, rnd() * H, (0.004 + rnd() * 0.01) * s, 'rgba(150,220,255,.9)', 0.6);
    c.shadowColor = '#7fe9ff'; c.shadowBlur = 0.03 * s;
    const bone = 'rgba(160,240,255,.95)', w = 0.012 * s, A = (k) => p(...AN[k]);
    c.lineWidth = w; c.strokeStyle = bone; c.beginPath(); c.arc(...A('head'), 0.095 * s, 0, 7); c.stroke();
    line(c, [p(0.1, 1.26), p(0.2, 1.25), p(0.22, 1.3)], w, bone);
    for (let i = 0; i <= 14; i++) { const q = lerp(A('neck'), A('pelvis'), i / 14); c.beginPath(); c.arc(q[0] - 0.03 * s, q[1], 0.012 * s, 0, 7); c.stroke(); }
    for (let i = 0; i < 6; i++) { const q = lerp(A('neck'), A('pelvis'), 0.12 + i * 0.07); c.beginPath(); c.moveTo(q[0] - 0.03 * s, q[1]); c.quadraticCurveTo(q[0] + 0.12 * s, q[1] - 0.02 * s, q[0] + 0.13 * s, q[1] + 0.05 * s); c.stroke(); }
    line(c, [A('pelvis'), A('knee')], w * 1.6, bone); line(c, [A('knee'), A('ankle')], w * 1.4, bone); line(c, [A('ankle'), A('toe')], w, bone);
    line(c, [A('shoulder'), A('elbow')], w, bone); line(c, [A('elbow'), A('hand')], w, bone);
    c.shadowBlur = 0;
    glow(c, ...A('heart'), 0.09 * s, 'rgba(255,60,170,1)'); glow(c, ...A('heart'), 0.04 * s, 'rgba(255,200,240,1)');
    glow(c, ...p(0.0, 1.03), 0.16 * s, 'rgba(60,200,255,.6)'); glow(c, ...A('belly'), 0.12 * s, 'rgba(255,150,60,.45)');
    glow(c, ...A('brain'), 0.14 * s, 'rgba(200,120,255,.9)'); glow(c, ...A('brain'), 0.03 * s, '#fff');
    c.globalCompositeOperation = 'source-over';
  },
  ink(c, W, H, p, s) {
    c.fillStyle = '#0d0b09'; c.fillRect(0, 0, W, H);
    const ch = '感知真假我嵌形体降临筛选求索尾声·', fs = Math.max(7, W / 64);
    c.font = `${fs}px "Noto Serif SC", serif`; c.textBaseline = 'top';
    const [bx, by] = p(...AN.brain);
    for (let y = 0; y < H; y += fs * 1.25) for (let x = 0; x < W; x += fs * 1.05) {
      const d = Math.hypot(x - bx, y - by) / W;
      c.fillStyle = `rgba(242,226,196,${Math.min(0.9, 0.12 + rnd() * 0.4 + 0.35 / (1 + d * 9))})`;
      c.fillText(ch[(rnd() * ch.length) | 0], x, y);
    }
    glow(c, bx, by, 0.2 * s, 'rgba(0,0,0,.85)'); glow(c, bx, by, 0.09 * s, 'rgba(255,200,110,.9)'); glow(c, bx, by, 0.018 * s, '#fff');
  },
  neural(c, W, H, p, s) {
    c.fillStyle = '#050818'; c.fillRect(0, 0, W, H);
    const A = (k) => p(...AN[k]), paths = [['brain', 'neck'], ['neck', 'pelvis'], ['pelvis', 'knee'], ['knee', 'ankle'], ['shoulder', 'elbow'], ['elbow', 'hand']];
    const pts = [];
    for (let i = 0; i < 70; i++) { const a = rnd() * 7, r = rnd() * 0.11 * s; const [x, y] = A('brain'); pts.push([x + Math.cos(a) * r, y + Math.sin(a) * r]); }
    paths.forEach(([a, b]) => { for (let i = 0; i < 16; i++) { const q = lerp(A(a), A(b), rnd()); pts.push([q[0] + (rnd() - 0.5) * 0.12 * s, q[1] + (rnd() - 0.5) * 0.12 * s]); } });
    c.globalCompositeOperation = 'lighter';
    pts.forEach((a, i) => { const near = pts.map((b, j) => [Math.hypot(a[0] - b[0], a[1] - b[1]), j]).sort((x, y) => x[0] - y[0]).slice(1, 4);
      near.forEach(([d, j]) => line(c, [a, pts[j]], 0.003 * s, `rgba(120,170,255,${0.5 - d / W})`)); });
    pts.forEach(([x, y], i) => glow(c, x, y, (0.012 + rnd() * 0.02) * s, i % 3 ? 'rgba(110,220,255,.95)' : 'rgba(230,110,255,.95)'));
    glow(c, ...A('brain'), 0.16 * s, 'rgba(190,120,255,.5)'); glow(c, ...A('brain'), 0.02 * s, '#fff');
    c.globalCompositeOperation = 'source-over';
  },
  mech(c, W, H, p, s) {
    const g = c.createLinearGradient(0, 0, W, H); g.addColorStop(0, '#3a414b'); g.addColorStop(1, '#14171c'); c.fillStyle = g; c.fillRect(0, 0, W, H);
    for (let i = 0; i < 18; i++) line(c, [[0, (i / 18) * H], [W, (i / 18) * H + 0.05 * s]], 1, 'rgba(0,0,0,.35)');
    const A = (k) => p(...AN[k]);
    const piston = (a, b, w) => { line(c, [a, b], w * s, '#59616b'); line(c, [a, lerp(a, b, 0.55)], w * 0.55 * s, '#c9d1da'); };
    piston(A('pelvis'), A('knee'), 0.11); piston(A('knee'), A('ankle'), 0.08); piston(A('shoulder'), A('elbow'), 0.06); piston(A('elbow'), A('hand'), 0.05); piston(A('pelvis'), A('neck'), 0.16);
    const gear = (x, y, r, n, col) => { c.fillStyle = col; c.beginPath(); for (let i = 0; i < n * 2; i++) { const a = (i / (n * 2)) * Math.PI * 2, rr = i % 2 ? r : r * 1.18; c.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); } c.fill(); c.fillStyle = '#1a1d22'; c.beginPath(); c.arc(x, y, r * 0.45, 0, 7); c.fill(); c.fillStyle = '#ff9b4a'; c.beginPath(); c.arc(x, y, r * 0.15, 0, 7); c.fill(); };
    gear(...A('knee'), 0.06 * s, 12, '#aab3bd'); gear(...A('pelvis'), 0.08 * s, 14, '#8e98a3'); gear(...A('shoulder'), 0.05 * s, 10, '#aab3bd'); gear(...A('elbow'), 0.04 * s, 9, '#c9d1da'); gear(...A('neck'), 0.035 * s, 8, '#c9d1da');
    const [hx, hy] = A('head'); c.fillStyle = '#262b32'; c.beginPath(); c.arc(hx, hy, 0.11 * s, 0, 7); c.fill();
    c.strokeStyle = '#ff9b4a'; c.lineWidth = 0.008 * s; c.beginPath(); c.arc(hx, hy, 0.08 * s, -1.2, 1.4); c.stroke();
    glow(c, hx + 0.06 * s, hy, 0.04 * s, 'rgba(255,170,80,1)');
    const [cx, cy] = A('chest'); for (let i = 0; i < 6; i++) { c.fillStyle = i % 2 ? '#ff9b4a' : '#111'; c.fillRect(cx - 0.06 * s + i * 0.02 * s, cy - 0.05 * s, 0.02 * s, 0.1 * s); }
    c.strokeStyle = 'rgba(80,220,210,.8)'; c.lineWidth = 0.006 * s; c.beginPath(); c.moveTo(...A('neck')); c.bezierCurveTo(...p(-0.2, 1.0), ...p(-0.25, 0.7), ...A('pelvis')); c.stroke();
    c.fillStyle = 'rgba(255,255,255,.75)'; c.font = `${Math.max(8, 0.035 * s)}px sans-serif`; c.fillText('J-04 膝', ...p(0.5, 0.68)); c.fillText('C-01 核心', ...p(0.1, 0.9));
  },
  prism(c, W, H, p, s) {
    c.fillStyle = '#0b0612'; c.fillRect(0, 0, W, H);
    const n = 10, g = [];
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) g.push([(i / n) * W + (i % n ? (rnd() - 0.5) * W / n * 0.8 : 0), (j / n) * H + (j % n ? (rnd() - 0.5) * H / n * 0.8 : 0)]);
    const hues = [320, 290, 190, 45, 340, 200];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const a = g[j * (n + 1) + i], b = g[j * (n + 1) + i + 1], d = g[(j + 1) * (n + 1) + i], e = g[(j + 1) * (n + 1) + i + 1];
      [[a, b, e], [a, e, d]].forEach((t) => { c.fillStyle = `hsla(${hues[(rnd() * 6) | 0]},80%,${35 + rnd() * 30}%,.92)`; c.beginPath(); t.forEach((q, k) => (k ? c.lineTo(...q) : c.moveTo(...q))); c.closePath(); c.fill(); c.strokeStyle = 'rgba(255,255,255,.35)'; c.lineWidth = 1; c.stroke(); });
    }
    c.globalCompositeOperation = 'lighter';
    const lg = c.createLinearGradient(0, 0, W, H); lg.addColorStop(0.35, 'rgba(255,255,255,0)'); lg.addColorStop(0.5, 'rgba(255,255,255,.35)'); lg.addColorStop(0.65, 'rgba(255,255,255,0)');
    c.fillStyle = lg; c.fillRect(0, 0, W, H); glow(c, ...p(...AN.brain), 0.12 * s, 'rgba(255,240,255,.8)');
    c.globalCompositeOperation = 'source-over';
  },
  strata(c, W, H, p, s) {
    const cols = ['#5b4a3a', '#7a6248', '#3f3a36', '#9a7a52', '#4e4540', '#6d5a46', '#2f2b29', '#857055'];
    let y = 0, k = 0;
    while (y < H) { const h = (0.03 + rnd() * 0.07) * s; c.fillStyle = cols[k++ % cols.length]; c.beginPath(); c.moveTo(0, y);
      for (let x = 0; x <= W; x += W / 30) c.lineTo(x, y + Math.sin(x / W * 9 + k) * 0.006 * s); c.lineTo(W, y + h + 2); c.lineTo(0, y + h + 2); c.fill(); y += h; }
    c.fillStyle = 'rgba(255,240,220,.5)'; c.font = `${Math.max(8, 0.03 * s)}px "Noto Sans SC", sans-serif`;
    ['背诵', '标准答案', '排名', '统一进度', '不许提问', '考纲'].forEach((t, i) => c.fillText(t, (0.08 + (i % 3) * 0.3) * W, (0.25 + i * 0.11) * H));
    const [hx, hy] = p(...AN.brain), pts = [[hx, hy]]; let x = hx;
    for (let yy = hy; yy < H; yy += 0.05 * s) { x += (rnd() - 0.5) * 0.06 * s; pts.push([x, yy]); }
    c.shadowColor = '#ffd27a'; c.shadowBlur = 0.04 * s; line(c, pts, 0.012 * s, '#ffe3a0'); c.shadowBlur = 0;
    glow(c, hx, hy, 0.1 * s, 'rgba(255,220,140,.8)');
  },
  print(c, W, H, p, s) {
    c.fillStyle = '#0d3b8a'; c.fillRect(0, 0, W, H);
    for (let i = 0; i <= 34; i++) { const v = (i / 34) * W, a = i % 5 ? 0.1 : 0.25; line(c, [[v, 0], [v, H]], 1, `rgba(255,255,255,${a})`); line(c, [[0, v], [W, v]], 1, `rgba(255,255,255,${a})`); }
    const A = (k) => p(...AN[k]), wc = 'rgba(255,255,255,.9)', lw = Math.max(1, 0.004 * s);
    ['head', 'pelvis', 'knee', 'elbow', 'shoulder'].forEach((k) => { const [x, y] = A(k); c.strokeStyle = wc; c.lineWidth = lw; c.beginPath(); c.arc(x, y, 0.035 * s, 0, 7); c.stroke(); line(c, [[x - 0.06 * s, y], [x + 0.06 * s, y]], lw, wc); line(c, [[x, y - 0.06 * s], [x, y + 0.06 * s]], lw, wc); });
    const [ax, ay] = p(0.75, 1.34), [bx, by] = p(0.75, 0.05);
    line(c, [[ax, ay], [bx, by]], lw, wc); c.fillStyle = wc; c.font = `${Math.max(9, 0.035 * s)}px sans-serif`; c.fillText('1.34', ax - 0.12 * s, (ay + by) / 2);
    [['#01 游戏网站', 'hand', [0.38, 1.45]], ['#02 3D 打印', 'knee', [0.55, 0.95]], ['#03《嵌》', 'brain', [-0.6, 1.55]], ['#04 本网站', 'pelvis', [-0.68, 0.3]]].forEach(([t, k, q]) => {
      const [x, y] = A(k), [tx, ty] = p(...q); line(c, [[x, y], [tx, ty]], lw, 'rgba(255,255,255,.7)'); c.fillText(t, tx + 4, ty - 4); });
  },
};

export function paint(id, c, W, H, { masked = false } = {}) {
  seed = 7 + id.length * 131;
  c.save(); painters[id](c, W, H, P(W, H), W / FRAME.size); c.restore();
  if (masked) { const m = document.createElement('canvas'); m.width = W; m.height = H; profile(m.getContext('2d'), W, H);
    c.save(); c.globalCompositeOperation = 'destination-in'; c.drawImage(m, 0, 0); c.restore(); }
}
