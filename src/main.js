// 切面主页：滚动驱动的一段影片。滚动位置就是时间轴——
// 房间里的人 → 夜里的城市 → 城市还原成数据 → 数据重组成同一个人 → 切开。
import { SECTIONS } from './sections.js';
import { tune, tuneReady, TUNE_DEFAULTS } from './tune.js';
import { applyLayout, copy, writeText } from './layout.js';
import { CHAPTERS, clamp01, follow, scrollOf, storyOf, SCROLL_LEN } from './stage/timeline.js';
import { createSequencer } from './observer/sequence.js';
import { pageFor } from './observer/pages.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
// 系统设了「减弱动态效果」，或者网址带 ?motion=reduce：不做缓动和自动的动态，章节之间直接切换
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches || params.get('motion') === 'reduce';
document.documentElement.classList.toggle('reduce', reduce);
const sc = $('scrolly'), stage = $('stage'), veil = $('veil'), barI = $('barI'), caption = $('caption'), labels = $('labels'), sliceNote = $('slice-note'), end = $('end');
let P = null, target = 0, cur = 0, curV = 0, chapterNow = -1, focusNow = -1, lastTick = performance.now();

// Direct mode 用的阶段按钮（比章节细）：[名字, 剧情时间]
// 1 以后是「观察」那一段（切片被送到显微镜下）：1 + 进度
const STAGES = [['房间', 0], ['退出', 0.2], ['城市', 0.325], ['扫描', 0.48], ['线框', 0.625], ['重组', 0.75], ['人', 0.845], ['切开', 0.915], ['切面', 1],
  ['出片', 1.1], ['悬臂', 1.2], ['进槽', 1.34], ['放平', 1.457], ['对焦', 1.623], ['镜下', 1.703], ['成页', 1.914], ['进屏', 2]];
const stageAt = (t) => { let i = 0; STAGES.forEach(([, u], k) => { if (t >= u - 0.03) i = k; }); return i; };

// ---------- 滚动位置 ↔ 时间 ----------
// 影片在滚动到 97% 时放完，最后一小段留给停在切面上。
// 滚动进度和剧情时间之间隔着 timeline.js 的 PACE：玻璃落下的那一段滚得慢，所以页面也相应加长，别的段落滚动的距离不变
const END = 0.97;
// 选中一片以后，页面在最下面多出一截（track），那一截的滚动就是「观察」的进度；放回去就收走
let track = null;   // { i 哪一片, top 从哪个滚动位置开始, len 走完要滚多少像素, extra 页面因此加长多少, screens 按几屏算的 }
const fitHeight = () => { sc.style.height = `calc(${(100 + 1050 * SCROLL_LEN).toFixed(1)}vh + ${track ? track.extra : 0}px)`; };   // 不放慢时是 1150vh
fitHeight();
const span = () => Math.max(1, sc.offsetHeight - (track ? track.extra : 0) - innerHeight);
const yOf = (t) => sc.offsetTop + scrollOf(t) * END * span() + (t >= 1 ? 2 : 0);
const yObs = (o) => track.top + o * END * track.len + (o >= 1 ? 2 : 0);
// 落脚：换了一个界面（切片回到手边、回到目录）以后，同一下滚动剩下的惯性不再往前传，停稳了再接着听。
// 画面钉在窗口里，所以等手停了再把滚动条悄悄挪到位，看不出来。
// 触控板一下能滑一两秒，滚轮一格一格之间也有空档：至少等转场走完，再等手停，都不设上限。只有停下来又重新用力推，才算新的一下。
let restFor = 0, warmed = false, prepTimer = 0, landing = null, lastScroll = 0, touching = false, pickTop = 0;   // landing：{ y 停稳以后滚动条该在哪, from 最早什么时候放行, low 惯性衰减到多小了 }；pickTop：选中那一刻的滚动位置
function landAt(y, hold = 500) { target = 1; landing = { y, from: performance.now() + hold, low: Infinity }; lastScroll = performance.now(); }
function settle(now) {
  if (!landing || touching || now < landing.from || (now - lastScroll < 180 && !landing.push)) return;
  const { y } = landing; landing = null; scrollTo({ top: y, behavior: 'instant' }); readScroll();
}
for (const [type, on] of [['touchstart', true], ['touchend', false], ['touchcancel', false]]) addEventListener(type, (e) => { touching = on || e.touches.length > 0; }, { passive: true });
addEventListener('wheel', (e) => {
  if (!landing) return;
  const d = Math.abs(e.deltaY); lastScroll = performance.now();
  if (lastScroll < landing.from) return;
  if (d > 12 && d > landing.low * 2.5) landing.push = true;
  landing.low = Math.min(landing.low, d);
}, { passive: true });
function readScroll() {
  lastScroll = performance.now();
  if (seq.state === 'leaving' || closing || homing || landing) return;
  // 选中了一片再往上滚：放回去，停在目录页（显微镜还没取到、没有往下那一截的时候也一样）
  if (seq.state === 'idle' && focusNow >= 0 && scrollY < (track ? track.top : pickTop) - 20) { toDirectory(); return; }
  target = storyOf(clamp01(-sc.getBoundingClientRect().top / span() / END));
  if (!track) return;
  const o = clamp01((scrollY - track.top) / track.len / END);
  if (seq.state !== 'idle') seq.scrub(o);
  else if (focusNow !== track.i) return;
  else if (o > 0.002) beginObserve(o);                           // 选中一片以后接着往下滚：送去观察
}
// 切片放回那一排里，停在目录页
function toDirectory() { landAt(yOf(1), reduce ? 0 : P.tune.returnTime * 1000); P.focus(-1); }
// 铺好（或重新量）多出来的那一截。从手边的位置开始算，所以一滚就有反应，没有空走的一段
function layTrack(i, top = scrollY) {
  if (landing) { landing = null; top = yOf(1); scrollTo({ top, behavior: 'instant' }); }
  const was = track ? track.extra : 0, base = sc.offsetHeight - was, screens = P.tune.obsScroll, len = screens * innerHeight;
  top = Math.max(yOf(1), Math.min(top, sc.offsetTop + base - innerHeight));
  if (seq.state === 'idle' && scrollY < top) scrollTo({ top, behavior: 'instant' });   // 切片还没完全拉开就点了：先对齐，免得接着往下滚被当成往上
  track = { i, top, len, screens, extra: Math.max(0, Math.ceil(top + len + innerHeight - sc.offsetTop - base)) };
  fitHeight(); document.body.classList.add('can-observe');
  clearTimeout(prepTimer); prepTimer = setTimeout(() => {   // 画面停稳了：先把切口和那一页备好
    if (focusNow !== i || seq.state !== 'idle' || reduce) return;
    if (!warmed) warmed = P.warm(); P.prepare(i); if (loadedFor !== i) loadPage(i); else next.hidden = false;
  }, 1150);
}
function dropTrack() { if (!track) return; clearTimeout(prepTimer); next.hidden = true; track = null; fitHeight(); document.body.classList.remove('can-observe'); }
addEventListener('scroll', readScroll, { passive: true });
addEventListener('resize', () => {
  if (!P || seq.state === 'leaving' || homing) return;
  if (landing) landing.y = yOf(1);
  const goal = seq.state === 'idle' ? -1 : seq.goal;
  if (track) layTrack(track.i, yOf(1));
  scrollTo({ top: goal < 0 ? yOf(target) : yObs(goal), behavior:'instant' });
});

function tick(now) {
  requestAnimationFrame(tick);
  const dt = Math.min(0.1, Math.max(0, (now - lastTick) / 1000)); lastTick = now;
  if (!P) return;
  settle(now);
  if (track && track.screens !== P.tune.obsScroll && seq.state !== 'leaving') {   // Direct 里改了滚动长度：停在原来的那一刻
    const goal = seq.goal; layTrack(track.i, track.top); if (seq.state !== 'idle') scrollTo({ top: yObs(goal), behavior: 'instant' });
  }
  const d = target - cur;
  // 观察时往回滚过了头：先把切片送回原位，主时间轴再接着往回走
  if ((seq.state === 'idle' || target >= 1) && (Math.abs(d) > 2e-5 || curV)) {
    if (reduce) { cur = target; curV = 0; } else [cur, curV] = follow(cur, curV, target, P.tune.scrollLag, dt);
    if (Math.abs(target - cur) < 1e-4 && Math.abs(curV) < 1e-3) { cur = target; curV = 0; }
    P.setT(cur);
  }
  if (seq.state !== 'idle') stepObserve(dt);
  // 停在目录页、什么都没动：趁这会儿让显微镜先在显卡里过一遍
  restFor = cur === 1 && seq.state === 'idle' && focusNow < 0 && !landing ? restFor + dt : 0;
  if (restFor > 0.7 && !warmed) warmed = P.warm();
}
// 落到某一刻：不经过中间的画面
function land(t, covered = false) {
  clearTimeout(veilTimer);
  if (!covered) veil.classList.remove('is-on');
  t = Number.isFinite(t) ? Math.min(2, Math.max(0, t)) : 0;
  if (seq.state !== 'idle') endObserve(true);
  landing = null; curV = 0;
  scrollTo({ top: yOf(Math.min(1, t)), behavior: 'instant' }); readScroll();
  cur = target; if (P) { P.focus(-1); P.setT(cur); P.snap(); }
  if (t > 1 && P) seekObserve(t - 1);   // 1…2：直接落到「观察」的某一刻，停在那里（Direct 的阶段按钮、备注）
}
// 去某一刻。近的就滚过去；远的先暗场、落下、再亮起来，免得整段影片在一秒里闪过去
let veilTimer = 0;
function goT(t) {
  if (seq.state !== 'idle' || closing) return;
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
  if (P && seq.state === 'idle' && !closing && veil.classList.contains('is-on')) { clearTimeout(veilTimer); veil.classList.remove('is-on'); }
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
  if (e.key === 'Escape' && P) { if (seq.state === 'idle') P.focus(-1); else cancelObserve(); }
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
function onSlices({ show, pos, hover, focus, ids, glow }) {
  labels.classList.toggle('is-on', show); labels.classList.toggle('has-focus', focus >= 0);
  if (!show) return;
  if (ids && ids.join() !== labelIds) makeLabels(ids);
  labelEls.forEach((el) => { const i = +el.dataset.i; el.style.transform = `translate(${pos[i].x.toFixed(1)}px,${pos[i].y.toFixed(1)}px)`; el.classList.toggle('is-hot', i === hover || i === focus); const g = glow ? glow[i].toFixed(2) : '0.00'; if (el.dataset.glow !== g) el.style.setProperty('--glow', el.dataset.glow = g); });
}
function onSelect(i) {
  labelEls.forEach(b => b.setAttribute('aria-pressed',String(i === +b.dataset.i)));
  if (i < 0 && seq.state !== 'idle' && !closing) endObserve(true);   // 场景自己把它放回去了（比如滚走了）
  focusNow = i; if (i >= 0) pickTop = Math.min(scrollY, yOf(1));
  if (i < 0) dropTrack();
  else P?.needObserver().then((ob) => { observeBtn.hidden = !ob; if (ob && focusNow === i && seq.state === 'idle' && !closing) layTrack(i); });   // 显微镜没取到：不给这个按钮，也没有往下滚的那一截
  sliceNote.classList.toggle('is-on', i >= 0); end.classList.toggle('is-on', i < 0 && cur > 0.985);
  if (i >= 0) { const k = (P?.giant.shown || []).indexOf(i) + 1 || i + 1, el = $('sliceNo'); el.dataset.copy = `slice.${k}`; writeText(el, copy(el.dataset.copy, String(k).padStart(2, '0'))); }
}
$('slice-back').addEventListener('click', () => P && P.focus(-1));

// ---------- 观察（THE OBSERVER）：选中一片，接着往下滚 → 运送、扫描 → 屏幕里出现下一页 → 镜头进屏 ----------
// 滚动就是进度，往回滚就倒着走。时序和状态在 observer/sequence.js，哪一片去哪一页在 observer/pages.js；
// 这里只管页面这一半：滚动的那一截（layTrack）、按钮、那一页本身（一个 iframe），和把它按透视贴到屏幕上。
const seq = createSequencer(), next = $('next'), observeBtn = $('slice-observe');
let pageReady = false, pageAlpha = 0, live = false, closing = false, homing = false, specimenURL = '', pageToken = 0, loadedFor = -1, pushed = false, obsTimer = 0, pageTop = 0;   // pageTop：那一页最近一次还没滚到顶是什么时候
const pageNo = (i) => (P.giant.shown.indexOf(i) + 1) || i + 1;

// 「置于镜下」：替人滚第一下，切片离开身体，后面就跟着手走了
observeBtn.addEventListener('click', () => {
  if (!P || !track || focusNow !== track.i || seq.state !== 'idle' || closing) return;
  if (!reduce) document.body.classList.add('is-nudged');   // 替人滚了第一下：停住以后提示还要接着往下滚
  scrollTo({ top: yObs(reduce ? 1 : 0.12), behavior: reduce ? 'instant' : 'smooth' });
});
function beginObserve(o) {
  const i = track.i;
  if (!P.observe(i)) return;
  seq.start(i); seq.scrub(o); enterObserve(i);
  if (reduce) { seq.skip(false); P.setO(seq.o); P.snap(); scrollTo({ top: track.top + track.len, behavior: 'instant' }); }   // 减弱动态效果：不放运送，直接是显微镜和屏幕的那个画面，页面好了再切过去
}
function enterObserve(i) {
  document.body.classList.add('is-observing'); document.body.classList.remove('is-arriving', 'is-arrived');
  live = false; pageAlpha = 0;
  if (loadedFor === i) next.hidden = false; else loadPage(i);   // 在起点来回滚：那一页不重新取
}
// 滚回了起点：切片又在手边，界面回来，还可以再往下滚
// 页面那一层收起来，场景还在画
function hidePage() {
  if (live) P.pause(false);
  live = false; pageAlpha = 0; next.hidden = true; next.className = 'next'; next.style.cssText = '';
  document.body.classList.remove('is-arriving', 'is-arrived');
}
// 按钮、Esc、后退键：切片自己飞回来，放回那一排里，回到目录。离得远（包括从那一页里退出来）就暗一下，直接落到放回去那一步，不再倒着经过显微镜
function goHome() {
  if (closing || homing) return;
  if (reduce || P.watching < 0) return endObserve();
  homing = true; landing = null; document.body.classList.add('is-homing');
  if (seq.state !== 'idle' && seq.o <= 0.3) return seq.scrub(0);
  closing = true; veil.classList.add('is-on');
  obsTimer = setTimeout(() => {
    obsTimer = 0; closing = false; seq.reset(); P.release(); P.snap(); hidePage();
    requestAnimationFrame(() => requestAnimationFrame(() => { homeObserve(); veil.classList.remove('is-on'); }));
  }, 330);
}
function homeObserve() {
  P.release(); hidePage(); document.body.classList.remove('is-observing', 'is-nudged', 'is-homing');
  if (!homing) return landAt(track.top);
  homing = false; toDirectory();
  if (history.state?.observer) history.replaceState(null, '', location.pathname + location.search);
}
// 那一页：现在才去取。量出它第一屏的字行（显微图像会重组成这个样子），把这一片的截面交给它
function loadPage(i) {
  const no = pageNo(i), total = P.giant.shown.length, page = pageFor(no, total), token = ++pageToken; loadedFor = i;
  pageReady = false; next.hidden = false; next.className = 'next'; next.style.cssText = ''; next.title = page.title || `第 ${no} 片`;
  next.onload = async () => {
    if (token !== pageToken) return;
    let doc = null; try { doc = next.contentDocument; } catch { /* 不同源的页面：照常显示，只是量不了 */ }
    if (doc?.body) {
      try { await Promise.race([doc.fonts.ready, new Promise((r) => setTimeout(r, 1500))]); } catch { /* 没有字体接口 */ }
      if (token !== pageToken) return;
      const pic = P.specimen(768);
      if (pic) {
        const blob = await new Promise((resolve) => pic.toBlob(resolve, 'image/jpeg', .94));
        if (token !== pageToken) return;
        if (blob) {
          if (specimenURL) URL.revokeObjectURL(specimenURL);
          specimenURL = URL.createObjectURL(blob);
          next.contentWindow?.postMessage({ type: 'qiemian:specimen', no, total, image: specimenURL }, location.origin);
          // 下一帧再量，避免把画面中即将消失的空图提示编成字形。
          await new Promise((resolve) => requestAnimationFrame(resolve));
          if (token !== pageToken) return;
        }
      }
      P.setLayout(measure(doc));
    }
    pageReady = true;
  };
  next.src = new URL(page.url, document.baseURI).href;
}
function measure(doc) {
  const W = next.clientWidth || 1, H = next.clientHeight || 1, rects = [], view = doc.defaultView;
  const fig = doc.querySelector('[data-specimen]'), fr = fig?.getBoundingClientRect();
  // 同源页就地量字，保留网页实际换行、字号和字距。离屏画布仅给粒子提供落点。
  const bitmap = doc.createElement('canvas'), scale = Math.min(1.5, 1440 / Math.max(W,H));
  bitmap.width = Math.ceil(W * scale); bitmap.height = Math.ceil(H * scale);
  const ctx = bitmap.getContext('2d');
  ctx.scale(scale,scale);
  ctx.fillStyle = '#fff';
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT), range = doc.createRange();
  for (let n; (n = walker.nextNode());) {
    const el = n.parentElement;
    if (!n.textContent.trim() || !el || el.closest('script, style, [hidden]')) continue;
    const st = view.getComputedStyle(el);
    if (el.closest('[data-specimen]') && !el.closest('figcaption')) continue;
    if (st.visibility === 'hidden' || st.display === 'none' || +st.opacity === 0) continue;
    range.selectNodeContents(n);
    const lines = [...range.getClientRects()];
    let from = 0;
    for (const r of lines) {
      if (r.width <= 2 || r.height <= 2 || r.top >= H) continue;
      let to = n.length;
      if (lines.length > 1) {
        // 二分查找该行末尾，不逐字读布局。
        let lo = from, hi = n.length;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          range.setStart(n, from); range.setEnd(n, mid);
          if (range.getBoundingClientRect().bottom <= r.bottom + .5) lo = mid;
          else hi = mid - 1;
        }
        to = Math.max(from, lo);
      }
      const text = n.data.slice(from,to).trim();
      from = to;
      if (r.bottom <= 0 || !text) continue;
      rects.push({ x: r.left/W, y: r.top/H, w: r.width/W, h: r.height/H });
      ctx.font = [st.fontStyle,st.fontWeight,st.fontSize,st.fontFamily].join(' ');
      ctx.letterSpacing = st.letterSpacing === 'normal' ? '0px' : st.letterSpacing;
      const fm = ctx.measureText(text);
      const ascent = fm.fontBoundingBoxAscent ?? parseFloat(st.fontSize)*.8;
      const descent = fm.fontBoundingBoxDescent ?? parseFloat(st.fontSize)*.2;
      ctx.fillText(text,r.left,r.top+(r.height+ascent-descent)/2,r.width);
    }
  }
  const { width, height } = bitmap;
  const pixels = ctx.getImageData(0,0,width,height).data, ink = [];
  for (let y = height-1; y >= 0; y--) for (let x = 0; x < width; x++) {
    if (pixels[4*(x+y*width)+3] > 85) ink.push((x+.5)/width, 1-(y+.5)/height);
  }
  return { hero: fr && fr.width > 8 ? { x: fr.left/W, y: fr.top/H, w: fr.width/W, h: fr.height/H } : null, rects, ink };
}
new ResizeObserver(() => {
  if (!pageReady || live || next.hidden) return;
  const doc = next.contentDocument;
  if (doc?.body) P.setLayout(measure(doc));
}).observe(next);
function stepObserve(dt) {
  if (closing) return;
  if (reduce) {
    if (seq.goal < 0.98 && !obsTimer && (seq.state === 'page' || seq.state === 'held')) { if (live) unlive(); seq.reset(); return endObserve(); }   // 往回滚：暗一下，回到切片
    if (seq.state === 'held' && pageReady && !obsTimer) {   // 页面好了：暗一下，切到页面
      veil.classList.add('is-on');
      obsTimer = setTimeout(() => { obsTimer = 0; if (seq.skip(true)) { P.setO(1); P.snap(); pageAlpha = 1; } requestAnimationFrame(() => requestAnimationFrame(() => veil.classList.remove('is-on'))); }, 330);
      return;
    }
  }
  seq.pace = homing ? 6 : 0; seq.lag = P.tune.scrollLag;   // 滚动的手感和主时间轴是同一个，不另外限速
  seq.leaveSeconds = P.tune.obsReturn;
  // 在那一页的顶上接着往回滚：镜头从屏幕里退出来，直接回到目录页
  // 从页面中间一口气滚回顶上的，剩下的惯性不算：在顶上停住了、再往回滚才是要走
  if (live) {
    const now = performance.now(), foot = track.top + track.len; let y = 0;
    try { y = next.contentWindow.scrollY; } catch { /* 不同源 */ }
    if (y > 0) pageTop = now;
    if (scrollY < foot - 2 && now - pageTop < 300) { pageTop = now; scrollTo({ top: foot, behavior: 'instant' }); }
    else if (seq.goal < 1) { leavePage(); return; }
  }
  const ev = reduce ? null : seq.tick(dt, pageReady);
  // 退屏收暗时停在最后一个退屏机位，不能先把镜头送回人物再遮住。
  if (ev === 'left') { goHome(); return; }
  if (ev === 'home') { homeObserve(); return; }
  P.setO(seq.o);
  if (seq.goal > 0.2) document.body.classList.remove('is-nudged');
  if (document.body.classList.contains('is-directing')) { const k = stageAt(P.storyT()); chips.querySelectorAll('.chip').forEach((c, i) => c.classList.toggle('on', i === k)); }
}
// 把一个 w × h 的元素映到屏幕上的四个角（左上、右上、右下、左下）的透视变换
function homography(w, h, [[x0, y0], [x1, y1], [x2, y2], [x3, y3]]) {
  const dx1 = x1 - x2, dx2 = x3 - x2, sx = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, sy = y0 - y1 + y2 - y3, den = dx1 * dy2 - dx2 * dy1 || 1e-9;
  const g = (sx * dy2 - dx2 * sy) / den, k = (dx1 * sy - sx * dy1) / den;
  const m = [(x1 - x0 + g * x1) / w, (y1 - y0 + g * y1) / w, 0, g / w, (x3 - x0 + k * x3) / h, (y3 - y0 + k * y3) / h, 0, k / h, 0, 0, 1, 0, x0, y0, 0, 1];
  return `matrix3d(${m.map((v) => +v.toFixed(9)).join(',')})`;
}
// 场景每一帧告诉这里：那一页的四个角现在落在窗口的哪里
function onObserver({ quad, front, clear, pose }) {
  if (import.meta.env.DEV) window.__obs = { front, clear, reorg: pose?.reorg, enter: pose?.enter, quad };
  if (seq.state === 'idle' || closing || live) return;
  const W = stage.clientWidth, H = stage.clientHeight;
  // 真实的页面在粒子排成字形后接管；屏幕在镜头背后、或被仪器挡住时不显示（下面是画出来的骨架）
  const want = front && clear && pageReady ? clamp01((pose.reorg - .754) / .234) : 0;
  pageAlpha = want * want * (3 - 2 * want);
  const on = pageAlpha > 0.004;
  next.style.opacity = on ? pageAlpha.toFixed(3) : '0'; next.classList.toggle('is-flying', on);
  if (on) next.style.transform = homography(W, H, quad);
  document.body.classList.toggle('is-arriving', pose.reorg > .20);
  // 到位：四个角和窗口的四个角都差不到三分之一个像素。去掉变换，从这一刻起它就是一张普通的网页
  if (seq.state === 'page' && pageAlpha > 0.995 && Math.max(...quad.map(([x, y], k) => Math.hypot(x - (k === 1 || k === 2 ? W : 0), y - (k >= 2 ? H : 0)))) < 0.34) arrive();
}
function arrive() {
  live = true; next.style.cssText = ''; next.className = 'next is-live'; document.body.classList.add('is-arrived'); P.pause(true);
  try { next.contentWindow.focus(); } catch { /* 不同源 */ }
  const no = String(pageNo(seq.slice)).padStart(2, '0');
  // 浏览器的后退键也能回到切面。来回滚着进出只占一条历史记录
  if (!history.state?.observer) { history[pushed ? 'replaceState' : 'pushState']({ observer: no }, '', `#specimen-${no}`); pushed = true; }
}
// 页面重新变回屏幕里的画面，场景接着画
function unlive() {
  P.pause(false); live = false; pageAlpha = 1; next.className = 'next is-flying'; next.style.opacity = '1'; document.body.classList.remove('is-arrived');
  if (seq.state === 'leaving') return;
  try { next.contentWindow.scrollTo(0, 0); } catch { /* 不同源 */ }
  if (history.state?.observer) history.replaceState(null, '', location.pathname + location.search);
}
// 从页面回到切面：镜头先从屏幕里退出来，页面散回成点，然后回到切片
function leavePage() {
  if (seq.state !== 'page' || closing) return;
  if (!reduce) seq.back();
  unlive();
  if (reduce) { seq.reset(); endObserve(); }
}
function cancelObserve() { if (seq.state === 'page') leavePage(); else if (seq.state !== 'idle') goHome(); }
// 收场：暗一下，切片回到人体，界面回来
function endObserve(instant = false) {
  if (closing) return; closing = !instant; clearTimeout(obsTimer); obsTimer = 0;
  const done = () => {
    pageToken++; loadedFor = -1; seq.reset(); pageReady = live = false; pageAlpha = 0;
    next.hidden = true; next.onload = null; next.removeAttribute('src'); next.className = 'next'; next.style.cssText = '';
    if (specimenURL) { URL.revokeObjectURL(specimenURL); specimenURL = ''; }
    document.body.classList.remove('is-observing', 'is-nudged', 'is-homing', 'is-arriving', 'is-arrived');
    if (history.state?.observer) history.replaceState(null, '', location.pathname + location.search);
    closing = homing = false; landing = null;
    if (P) { P.pause(false); P.release(); P.focus(-1); P.setO(0); scrollTo({ top: yOf(1), behavior: 'instant' }); readScroll(); cur = target; curV = 0; P.setT(cur); P.snap(); }
  };
  if (instant) return done();
  veil.classList.add('is-on');
  obsTimer = setTimeout(() => { obsTimer = 0; done(); requestAnimationFrame(() => requestAnimationFrame(() => veil.classList.remove('is-on'))); }, 330);
}
// Direct：直接落到「观察」的某一刻，停住
function seekObserve(o) {
  P.needObserver().then((ob) => {
    if (!ob || closing) return;
    if (P.watching < 0) { const i = P.giant.shown[P.giant.shown.length >> 1]; if (!P.observe(i, true)) return; enterObserve(i); }
    if (!track || track.i !== P.watching) layTrack(P.watching, yOf(1));
    seq.seek(P.watching, o); scrollTo({ top: yObs(o), behavior: 'instant' }); P.setO(o); P.snap();
  });
}
$('obs-skip').addEventListener('click', () => { if (seq.skip(pageReady)) { scrollTo({ top: track.top + track.len, behavior: 'instant' }); P.setO(seq.o); P.snap(); } });
$('obs-cancel').addEventListener('click', cancelObserve);
addEventListener('message', (e) => { if (e.source !== next.contentWindow || e.data?.type !== 'qiemian:back') return; if (history.state?.observer) history.back(); else leavePage(); });
addEventListener('popstate', () => { pushed = false; if (seq.state === 'page') leavePage(); });
// 按了「返回切面」、正在退出来的那一两秒：不听滚动的
for (const type of ['wheel', 'touchmove']) addEventListener(type, (e) => { if (seq.state === 'leaving' || closing || homing) e.preventDefault(); }, { passive: false });
// 停在目录页、什么都没选就往下滚：没有下一段可滚，让切片和那句提示亮一下
function nudge() {
  if (!P || track || focusNow >= 0 || seq.state !== 'idle' || cur < 0.985 || scrollY < sc.offsetTop + sc.offsetHeight - innerHeight - 4 || end.classList.contains('is-calling')) return;
  P.invite(); end.classList.add('is-calling'); setTimeout(() => end.classList.remove('is-calling'), 1600);
}
addEventListener('wheel', (e) => { if (e.deltaY > 0) nudge(); }, { passive: true });
addEventListener('touchend', nudge, { passive: true });
fill($('observer')); fill($('slice-note'));

// 索引：现有的七个题目
const index = $('index');
function drawIndex() {
  $('index-list').innerHTML = SECTIONS.map((s) => `<li><span class="no" data-copy="section.${s.id}.no">${esc(s.no)}</span><span class="name"><span data-copy="section.${s.id}.name">${esc(s.name)}</span><em data-copy="section.${s.id}.topic">${esc(s.topic)}</em></span><span class="sub" data-copy="section.${s.id}.sub">${esc(s.sub)}</span></li>`).join('');
  fill($('index-list'));
}
drawIndex();
// Text 工具改了程序填的文字：重画
addEventListener('qiemian:copy', () => { drawChapters(); drawIndex(); if (chapterNow >= 0) drawCaption(CHAPTERS[chapterNow]); fill(labels); fill($('slice-note')); fill($('observer')); });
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
    onState: showUI, onProgress, onSlices, onSelect, onObserver,
    onLost: () => { veil.classList.add('is-on'); },
    onPace: () => { const t = cur; fitHeight(); if (P) land(t); },   // 玻璃那一段滚动的快慢变了：页面改长短，画面留在原地
  })).then((world) => {
    P = world; makeLabels(P.giant.shown);
    if (params.has('t')) land(+params.get('t')); else { readScroll(); cur = target; P.setT(cur); P.snap(); }
    loader.classList.add('is-done'); setTimeout(() => loader.remove(), 1300);
    requestAnimationFrame(tick);
    if (import.meta.env.DEV) { window.__P = P; window.__land = land; window.__shot = shot; window.__seq = seq; directButton();
      // 不等浏览器，立刻走 n 帧（面板在后台时动画帧很慢，检查完整流程用）
      window.__run = (n = 1, dt = 1 / 60) => { for (let i = 0; i < n; i++) { if (seq.state !== 'idle') stepObserve(dt); P.step(1); } return { state: seq.state, o: +seq.o.toFixed(4), live, pageReady, alpha: +pageAlpha.toFixed(3) }; }; }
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
    stages: STAGES.map(([n]) => n), stage: () => stageAt(P.storyT()),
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
