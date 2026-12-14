// 切面主页：滚动驱动的一段影片。滚动位置就是时间轴——
// 房间里的人 → 夜里的城市 → 城市还原成数据 → 数据重组成同一个人 → 切开。
import { SECTIONS } from './sections.js';
import { tune, tuneReady, TUNE_DEFAULTS } from './tune.js';
import { applyLayout, copy, writeText } from './layout.js';
import { CHAPTERS, clamp01, scrollOf, storyOf, SCROLL_LEN } from './stage/timeline.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
// 系统设了「减弱动态效果」，或者网址带 ?motion=reduce：不做缓动和自动的动态，章节之间直接切换
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches || params.get('motion') === 'reduce';
document.documentElement.classList.toggle('reduce', reduce);
const sc = $('scrolly'), stage = $('stage'), veil = $('veil'), barI = $('barI'), caption = $('caption'), labels = $('labels'), sliceNote = $('slice-note'), end = $('end');
let P = null, target = 0, cur = 0, chapterNow = -1, focusNow = -1, lastTick = performance.now();

// Direct mode 用的阶段按钮（比章节细）：[名字, 剧情时间]
const STAGES = [['房间', 0], ['退出', 0.2], ['城市', 0.325], ['扫描', 0.48], ['线框', 0.625], ['重组', 0.75], ['人', 0.845], ['切开', 0.915], ['切面', 1]];
const stageAt = (t) => { let i = 0; STAGES.forEach(([, u], k) => { if (t >= u - 0.03) i = k; }); return i; };

// ---------- 滚动位置 ↔ 时间 ----------
// 影片在滚动到 97% 时放完，最后一小段留给停在切面上。
// 滚动进度和剧情时间之间隔着 timeline.js 的 PACE：玻璃落下的那一段滚得慢，所以页面也相应加长，别的段落滚动的距离不变
const END = 0.97;
const fitHeight = () => { sc.style.height = `${(100 + 1050 * SCROLL_LEN).toFixed(1)}vh`; };   // 不放慢时是 1150vh
fitHeight();
const span = () => Math.max(1, sc.offsetHeight - innerHeight);
const yOf = (t) => sc.offsetTop + scrollOf(t) * END * span() + (t >= 1 ? 2 : 0);
function readScroll() { target = storyOf(clamp01(-sc.getBoundingClientRect().top / span() / END)); }
addEventListener('scroll', readScroll, { passive: true });
addEventListener('resize', () => {
  if (P) scrollTo({ top:yOf(target), behavior:'instant' });
});

function tick(now) {
  requestAnimationFrame(tick);
  const dt = Math.min(0.1, (now - lastTick) / 1000); lastTick = now;
  if (!P) return;
  const d = target - cur;
  if (Math.abs(d) > 2e-5) { cur = Math.abs(d) < 1e-4 || reduce ? target : cur + d * (1 - Math.exp(-dt * 6.5)); P.setT(cur); }
}
// 落到某一刻：不经过中间的画面
function land(t, covered = false) {
  clearTimeout(veilTimer);
  if (!covered) veil.classList.remove('is-on');
  t = Number.isFinite(t) ? clamp01(t) : 0;
  scrollTo({ top: yOf(t), behavior: 'instant' }); readScroll();
  cur = target; if (P) { P.focus(-1); P.setT(cur); P.snap(); }
}
// 去某一刻。近的就滚过去；远的先暗场、落下、再亮起来，免得整段影片在一秒里闪过去
let veilTimer = 0;
function goT(t) {
  clearTimeout(veilTimer);
  if (reduce) return land(t);
  if (Math.abs(t - cur) < 0.1) {
    veil.classList.remove('is-on');
    return scrollTo({ top: yOf(t), behavior: 'smooth' });
  }
  veil.classList.add('is-on');
  veilTimer = setTimeout(() => {
    land(t,true);
    requestAnimationFrame(() => requestAnimationFrame(() => veil.classList.remove('is-on')));
  },330);
}
for (const type of ['wheel','touchstart']) addEventListener(type, () => {
  if (P && veil.classList.contains('is-on')) { clearTimeout(veilTimer); veil.classList.remove('is-on'); }
}, { passive:true });

// ---------- 界面 ----------
const chaptersEl = $('chapters');
// 程序填进去的文字（章节、切片编号、索引）：每段都带 data-copy，Direct 的 Text 工具改写后存在 tune.copy，这里重画
const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
const fill = (root) => root.querySelectorAll('[data-copy]').forEach((el) => { const v = copy(el.dataset.copy, el.dataset.orig ?? (el.dataset.orig = el.textContent)); if (el.textContent !== v) writeText(el, v); });
function drawChapters() {
  chaptersEl.innerHTML = CHAPTERS.map((c, i) => `<button type="button" data-i="${i}" aria-label="第 ${i + 1} 章：${esc(copy(`chapter.${c.id}.name`, c.name))}"><span data-copy="chapter.${c.id}.name">${esc(c.name)}</span><b data-copy="chapter.${c.id}.no">${c.no}</b></button>`).join('');
  fill(chaptersEl); if (chapterNow >= 0) chaptersEl.children[chapterNow]?.setAttribute('aria-current', 'true');
}
drawChapters();
chaptersEl.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) goT(CHAPTERS[+b.dataset.i].at); });
const chips = $('chips');
chips.innerHTML = STAGES.map(([n, t]) => `<button type="button" class="chip" data-t="${t}">${n}</button>`).join('');
chips.addEventListener('click', (e) => { const b = e.target.closest('.chip'); if (b) land(+b.dataset.t); });
$('skip').addEventListener('click', () => goT(1));
$('replay').addEventListener('click', () => goT(0));
$('mark').addEventListener('click', (e) => { e.preventDefault(); goT(0); });
$('skip-link').addEventListener('click', (e) => { e.preventDefault(); goT(1); setTimeout(() => end.focus({ preventScroll: true }), 900); });
addEventListener('keydown', (e) => {
  if (e.target.closest?.('input, textarea, [contenteditable], dialog') || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'Escape' && P) P.focus(-1);
  if (/^[1-5]$/.test(e.key) && !document.body.classList.contains('is-directing')) goT(CHAPTERS[+e.key - 1].at);
});

let capTimer = 0;
function showUI({ t, chapter }) {
  barI.style.transform = `scaleX(${t.toFixed(4)})`;
  stage.style.setProperty('--title', clamp01(1 - t / 0.03).toFixed(3));
  end.classList.toggle('is-on', t > 0.985 && focusNow < 0);
  chips.querySelectorAll('.chip').forEach((c, i) => c.classList.toggle('on', i === stageAt(t)));
  if (chapter === chapterNow) return;
  const first = chapterNow < 0; chapterNow = chapter;
  chaptersEl.querySelectorAll('button').forEach((b, i) => (i === chapter ? b.setAttribute('aria-current', 'true') : b.removeAttribute('aria-current')));
  const c = CHAPTERS[chapter], write = () => { drawCaption(c); caption.classList.remove('is-out'); applyLayout(); };
  clearTimeout(capTimer);
  if (first || reduce) write(); else { caption.classList.add('is-out'); capTimer = setTimeout(write, 420); }
}

function drawCaption(c) {
  for (const [id, key, v] of [['capNo', 'no', c.no], ['capName', 'name', c.name], ['capLine', 'line', c.line]]) {
    const el = $(id); el.dataset.copy = `chapter.${c.id}.${key}`; writeText(el, copy(el.dataset.copy, v));
  }
}
// 切片的编号：真的按钮，键盘也能选
let labelEls = [];
// ids：还在的切片（场景里的序号）。编号按它们的先后从 01 数起；去掉的片没有编号
let labelIds = '';
function makeLabels(ids) {
  const n = ids.length; labelIds = ids.join();
  { const el = $('sliceOf'); el.dataset.copy = 'slice.count'; writeText(el, copy('slice.count', String(n).padStart(2, '0'))); }
  labels.innerHTML = ids.map((s, k) => `<button type="button" data-i="${s}" aria-label="切面 ${k + 1}，共 ${n} 片" data-copy="slice.${k + 1}">${String(k + 1).padStart(2, '0')}</button>`).join('');
  fill(labels);
  labelEls = [...labels.children];
}
labels.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b && P) P.focus(P.focused === +b.dataset.i ? -1 : +b.dataset.i); });
function onSlices({ show, pos, hover, focus, ids }) {
  labels.classList.toggle('is-on', show); labels.classList.toggle('has-focus', focus >= 0);
  if (!show) return;
  if (ids && ids.join() !== labelIds) makeLabels(ids);
  labelEls.forEach((el) => { const i = +el.dataset.i; el.style.transform = `translate(${pos[i].x.toFixed(1)}px,${pos[i].y.toFixed(1)}px)`; el.classList.toggle('is-hot', i === hover || i === focus); });
}
function onSelect(i) {
  labelEls.forEach(b => b.setAttribute('aria-pressed',String(i === +b.dataset.i)));
  focusNow = i; sliceNote.classList.toggle('is-on', i >= 0); end.classList.toggle('is-on', i < 0 && cur > 0.985);
  if (i >= 0) { const k = (P?.giant.shown || []).indexOf(i) + 1 || i + 1, el = $('sliceNo'); el.dataset.copy = `slice.${k}`; writeText(el, copy(el.dataset.copy, String(k).padStart(2, '0'))); }
}
$('slice-back').addEventListener('click', () => P && P.focus(-1));

// 索引：现有的七个题目
const index = $('index');
function drawIndex() {
  $('index-list').innerHTML = SECTIONS.map((s) => `<li><span class="no" data-copy="section.${s.id}.no">${esc(s.no)}</span><span class="name"><span data-copy="section.${s.id}.name">${esc(s.name)}</span><em data-copy="section.${s.id}.topic">${esc(s.topic)}</em></span><span class="sub" data-copy="section.${s.id}.sub">${esc(s.sub)}</span></li>`).join('');
  fill($('index-list'));
}
drawIndex();
// Text 工具改了程序填的文字：重画
addEventListener('qiemian:copy', () => { drawChapters(); drawIndex(); if (chapterNow >= 0) drawCaption(CHAPTERS[chapterNow]); fill(labels); fill($('slice-note')); });
for (const id of ['open-index', 'open-index-2']) $(id).addEventListener('click', () => index.showModal());
$('close-index').addEventListener('click', () => index.close());
index.addEventListener('click', (e) => { if (e.target === index) index.close(); });

// 在 Direct mode 里移动、改写的东西（正式网站也要）
tuneReady.then(() => applyLayout());

// ---------- 载入 ----------
const loader = $('loader'), loadI = $('loadI'), loadText = $('loadText');
const onProgress = (p, text) => { loadI.style.transform = `scaleX(${p.toFixed(3)})`; if (text != null) loadText.textContent = text || '好了'; };
function pickQuality() {
  const coarse = matchMedia('(pointer: coarse)').matches, small = Math.min(screen.width, screen.height) < 700;
  const weak = (navigator.hardwareConcurrency || 8) <= 4 || (navigator.deviceMemory || 8) <= 4;
  const want = params.get('q'), low = want ? want === 'low' : (coarse && small) || weak;
  const q = low ? { name: 'low', low: true, dprMax: 1.25, dprMin: 0.75, samples: 2, points: 110000 }
    : { name: 'high', low: false, dprMax: 1.5, dprMin: 0.8, samples: 4, points: 420000 };
  if (+params.get('dpr') > 0) q.dprMax = q.dprMin = Math.min(3,+params.get('dpr')); // 测性能、拍图
  return q;
}
// 浏览器画不了 3D：五张静帧
function fallback(why) {
  document.body.classList.add('no-gl'); $('fallback').hidden = false;
  if (why) $('fallback-note').textContent = why;
  $('fallback-list').innerHTML = CHAPTERS.map((c) => `<li><img src="${import.meta.env.BASE_URL}img/still-${c.id}.jpg" alt="${c.name}：${c.line}" width="1600" height="900" loading="lazy"><p class="caption__label"><span>${c.no}</span><span class="caption__rule"></span><span>${c.name}</span></p><p class="caption__line">${c.line}</p></li>`).join('');
}
const canGL = (() => { try { return !!document.createElement('canvas').getContext('webgl2'); } catch { return false; } })();
if (!canGL || params.has('nogl')) fallback();
else {
  const quality = pickQuality();
  Promise.all([import('./stage/world.js'), tuneReady]).then(([{ createWorld }]) => createWorld(stage, {
    quality, reduce, defaults: TUNE_DEFAULTS, tune: { ...tune.values, cams: tune.cams },
    onState: showUI, onProgress, onSlices, onSelect,
    onLost: () => { veil.classList.add('is-on'); },
    onPace: () => { const t = cur; fitHeight(); if (P) land(t); },   // 玻璃那一段滚动的快慢变了：页面改长短，画面留在原地
  })).then((world) => {
    P = world; makeLabels(P.giant.shown);
    if (params.has('t')) land(+params.get('t')); else { readScroll(); cur = target; P.setT(cur); P.snap(); }
    loader.classList.add('is-done'); setTimeout(() => loader.remove(), 1300);
    requestAnimationFrame(tick);
    if (import.meta.env.DEV) { window.__P = P; window.__land = land; window.__shot = shot; directButton(); }
  }).catch((err) => { console.error(err); fallback('3D 画面没能载入，下面是五个阶段的静帧。'); });
}

// 开发用：把某一刻的 3D 画面存成 direction/captures/<name>.jpg（文档里的图和静帧就是这样拍的）
async function shot(name, t, w = 1920) {
  if (t != null) land(t);
  await new Promise((r) => setTimeout(r, 700));
  const data = P.capture(w).toDataURL('image/jpeg', 0.92);
  return (await fetch('/__direct/capture', { method: 'POST', body: JSON.stringify({ name, data }) })).json();
}

// ---------- Direct mode：只在本地开发服务器里有（npm run direct） ----------
// 打包时 import.meta.env.DEV 是 false，这一段连同面板代码都不会进 dist。
let direct = null;
function openDirect() {
  if (direct) return direct.then((d) => d.toggle());
  if (!params.has('direct')) history.replaceState(null, '', '?direct' + location.hash);
  // 备注里「点中的切片」：现在切片只有编号，还没有内容
  const slices = Array.from({ length: P.slices }, (_, i) => ({ id: `slice-${i + 1}`, no: String(i + 1).padStart(2, '0'), name: '' }));
  direct = import('./direct/direct.js').then((m) => m.mount({
    P, tune, sections: slices,
    stages: STAGES.map(([n]) => n), stage: () => stageAt(cur),
    goTo: jumpTo, land,
  }));
}
// 点面板里的一条备注时，页面跳到写备注时的位置 y（像素）。
// 只改滚动的话，tick() 会让场景从现在的时刻一路快进或倒放到那里。
function jumpTo(y) {
  scrollTo({ top: y, behavior: 'auto' });
  readScroll();
  cur = target; P?.setT(cur); P?.snap();
}
function directButton() {
  if (!import.meta.env.DEV) return;
  const b = document.createElement('button');
  b.className = 'direct-open'; b.textContent = 'DIRECT'; b.title = '打开或收起 Direct 面板（H）';
  // 样式写在这里而不是 style.css，免得进正式网站
  b.style.cssText = 'position:fixed;right:14px;bottom:10px;z-index:10011;min-height:0;padding:7px 10px;border:1px solid #8fe6c644;'
    + 'font:500 10px/1 ui-monospace,monospace;letter-spacing:.16em;color:#b7d5c8;background:#020b09be;cursor:pointer';
  b.addEventListener('click', openDirect);
  document.body.append(b);
  if (params.has('direct')) openDirect();
}
