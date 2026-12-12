// 切面主页：滚动驱动的 3D 场景。往下滚，房间按渲染层崩解，玻璃落下把少年切开，滚到底是七片切面组成的目录。
import { SECTIONS } from './sections.js';
import { tune, tuneReady } from './tune.js';
import { applyLayout } from './layout.js';

// 阶段：剧情时间换算成滚动位置（与 proto.js 的 WARP 一致）
const WARP = [[0, 0], [0.395, 0.548], [0.524, 0.553], [0.592, 0.645], [1, 1]];
const unwarp = (u) => { for (let i = 1; i < WARP.length; i++) if (u <= WARP[i][1] || i === WARP.length - 1) { const a = WARP[i - 1], b = WARP[i]; return a[0] + (b[0] - a[0]) * Math.min(1, Math.max(0, (u - a[1]) / (b[1] - a[1]))); } };
const STAGES = [['完整', 0], ['贴图', 0.12], ['颜色', 0.26], ['细节', 0.38], ['粗模', 0.48], ['城市', 0.551], ['玻璃', 0.6], ['目录', 1]].map(([n, u]) => [n, +unwarp(u).toFixed(3)]);
// 字幕暂时不用（文案留着备用）
// const SUBS = [[0, 0.12, '这个世界，可能是假的。'], [0.17, 0.32, '我对它的一切了解，都来自感知。'], [0.42, 0.56, '感知它的身体，也由它构成。'], [0.68, 0.83, '那么，“我”在哪里？'], [0.93, 1.01, '在这里。选一片，或继续往下。']];

const $ = (id) => document.getElementById(id);
const chips = $('chips'), panel = $('panel'), sc = $('scrolly'), barI = $('barI');
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
let P = null, target = 0, cur = 0, stageNow = 0;

// 阶段按钮（只在 Direct mode 开着时显示）和“直接到目录”
chips.innerHTML = STAGES.map(([n, t]) => `<button class="chip" data-t="${t}">${n}</button>`).join('');
const span = () => Math.max(1, sc.offsetHeight - innerHeight);
const scrollToT = (t) => scrollTo({ top: sc.offsetTop + (Math.min(1, t) / 1.06) * span() + (t >= 1 ? 4 : 0), behavior: reduce ? 'auto' : 'smooth' });
chips.addEventListener('click', (e) => { const b = e.target.closest('.chip'); if (b) scrollToT(+b.dataset.t); });
$('skip').addEventListener('click', () => scrollToT(1));

// 滚动位置就是时间轴
function readScroll() { const r = sc.getBoundingClientRect(); target = Math.min(1, Math.max(0, -r.top / span()) * 1.06); }
addEventListener('scroll', readScroll, { passive: true }); addEventListener('resize', readScroll); readScroll();
function showUI(t, stage) {
  stageNow = stage;
  chips.querySelectorAll('.chip').forEach((c, i) => c.classList.toggle('on', i === stage));
  barI.style.width = (t * 100).toFixed(1) + '%';
}
function tick() {
  if (P && Math.abs(target - cur) > 0.0003) {
    cur += (target - cur) * (reduce ? 1 : 0.14);
    if (cur < 0.97 && panel.classList.contains('on')) P.focus(-1);
    P.setT(cur);
  }
  requestAnimationFrame(tick);
}

// 点中一片切面
function onSelect(i) {
  panel.classList.toggle('on', i >= 0); if (i < 0) return;
  const s = SECTIONS[i];
  $('pNo').textContent = `切面 ${s.no}`;
  $('pName').textContent = `${s.name} · ${s.topic}`;
  $('pSub').textContent = s.sub;
}
$('pBack').addEventListener('click', () => P && P.focus(-1));
addEventListener('keydown', (e) => { if (e.key === 'Escape' && P) P.focus(-1); });

// 负责人在 Direct mode 里移动、改写的东西（正式网站也要）
tuneReady.then(() => applyLayout());

const low = matchMedia('(max-width: 700px)').matches || (navigator.hardwareConcurrency || 8) <= 4;
Promise.all([import('./proto.js'), tuneReady]).then(([{ createPrototype }]) => {
  P = createPrototype($('stage'), {
    low, tune: { ...tune.values, cams: tune.cams },
    onState: ({ t, stage }) => showUI(t, stage),
    onSelect,
  });
  $('load').remove();
  cur = -1; tick();
  if (import.meta.env.DEV) { window.__P = P; directButton(); }
}).catch(() => { $('load').textContent = '3D 场景没能加载（可能浏览器不支持 WebGL）。'; });

// ---------- Direct mode：只在本地开发服务器里有（npm run direct） ----------
// 打包时 import.meta.env.DEV 是 false，这一段连同面板代码都不会进 dist。
let direct = null;
function openDirect() {
  if (direct) return direct.then((d) => d.toggle());
  if (!new URLSearchParams(location.search).has('direct')) history.replaceState(null, '', '?direct' + location.hash);
  direct = import('./direct/direct.js').then((m) => m.mount({
    P, tune, sections: SECTIONS,
    stages: STAGES.map(([n]) => n), stage: () => stageNow,
    goTo: jumpTo,
  }));
}
// 点面板里的一条备注时，页面跳到写备注时的位置 y（像素）。
// 只改滚动的话，tick() 会让场景从现在的时刻一路快进或倒放到那里（每帧走剩下距离的 14%）。
function jumpTo(y) {
  scrollTo({ top: y, behavior: 'auto' });
  readScroll();
  // TODO(human)
}
function directButton() {
  if (!import.meta.env.DEV) return;
  const b = document.createElement('button');
  b.className = 'direct-open'; b.textContent = 'DIRECT'; b.title = '打开或收起 Direct 面板（H）';
  // 样式写在这里而不是 style.css，免得进正式网站
  b.style.cssText = 'position:fixed;left:12px;bottom:14px;z-index:10011;min-height:0;padding:7px 14px;border-radius:999px;border:0;'
    + 'font:600 12px/1 ui-sans-serif,system-ui,sans-serif;letter-spacing:.16em;color:#fff;background:#ff3b6b;box-shadow:0 6px 20px rgb(0 0 0 / .4);cursor:pointer';
  b.addEventListener('click', openDirect);
  document.body.append(b);
  if (new URLSearchParams(location.search).has('direct')) openDirect();
}
