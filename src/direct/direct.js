// Direct mode：在页面上钉备注、用滑块调画面、取镜头、移动和改写文字，全部存成 Claude 读的文件。
// 从音乐网站（replay-2026-gallery）的 Direct mode 移植过来，房间换成了这里的崩解阶段。
// 只在开发服务器里加载（src/main.js 的 openDirect()，存盘见 tools/direct-server.js）。
import { Pane } from 'tweakpane';
import { TUNE_DEFAULTS, tuneToSave } from '../tune.js';
import { applyLayout } from '../layout.js';
import { SCHEMA } from './schema.js';
import { mountMover } from './move.js';
import { mountTextEditor } from './text.js';
import { mountCamera, CAM_KEYS } from './camera.js';
import './direct.css';

const round = (v, d = 3) => Math.round(v * 10 ** d) / 10 ** d;
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

async function post(route, body) {
  const res = await fetch('/__direct/' + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error((await res.json()).error || res.statusText);
  return res.json();
}

// 工具位置只在本标签页里记住。标题栏固定在外面，长面板内部滚动，拖到下方也能继续操作。
function mountPanel(shell) {
  const key = 'qiemian.direct.panel';
  const head = el('header', 'direct-head'), body = el('div', 'direct-body');
  const grip = el('span', 'direct-grip', 'Direct');
  grip.tabIndex = 0;
  grip.title = '拖动或用方向键移动面板，双击或按 Home 复位';
  const reset = el('button', 'direct-reset', '复位'), fold = el('button', 'direct-fold', '收起');
  reset.title = '面板移回右上角';
  fold.setAttribute('aria-expanded', 'true');
  head.append(grip, reset, fold); shell.append(head, body);

  let pos = null, drag = null;
  try { pos = JSON.parse(sessionStorage.getItem(key)); } catch { /* 存储不可用时仍能拖动 */ }
  function place(x = pos?.x, y = pos?.y) {
    if (shell.hidden) return;
    const edge = 12;
    const maxX = innerWidth - shell.offsetWidth - edge;
    const maxY = innerHeight - (body.hidden ? head.offsetHeight + 2 : 194) - edge;
    pos = {
      x: Math.max(edge, Math.min(maxX, Number.isFinite(x) ? x : maxX)),
      y: Math.max(edge, Math.min(maxY, Number.isFinite(y) ? y : edge)),
    };
    shell.style.left = pos.x + 'px';
    shell.style.setProperty('--direct-top', pos.y + 'px');
  }
  function remember() {
    try { sessionStorage.setItem(key, JSON.stringify(pos)); } catch { /* 仅当前页面有效 */ }
  }
  function home() { pos = null; place(); remember(); }
  grip.addEventListener('pointerdown', (e) => {
    if (e.button || !e.isPrimary) return;
    grip.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, dx: e.clientX - pos.x, dy: e.clientY - pos.y };
  });
  grip.addEventListener('pointermove', (e) => {
    if (drag?.id === e.pointerId) place(e.clientX - drag.dx, e.clientY - drag.dy);
  });
  grip.addEventListener('lostpointercapture', () => { drag = null; remember(); });
  grip.addEventListener('dblclick', home);
  grip.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 40 : 10;
    if (e.key === 'Home') home();
    else if (e.key === 'ArrowLeft') place(pos.x - step, pos.y);
    else if (e.key === 'ArrowRight') place(pos.x + step, pos.y);
    else if (e.key === 'ArrowUp') place(pos.x, pos.y - step);
    else if (e.key === 'ArrowDown') place(pos.x, pos.y + step);
    else return;
    e.preventDefault(); remember();
  });
  reset.addEventListener('click', home);
  fold.addEventListener('click', () => {
    body.hidden = !body.hidden;
    fold.textContent = body.hidden ? '展开' : '收起';
    fold.setAttribute('aria-expanded', String(!body.hidden));
    place();
  });
  addEventListener('resize', () => place());
  place();
  return { body, place };
}

// api：{ P 场景, tune, stages 阶段名, stage() 现在的阶段序号, goTo(y) 滚到某个位置, land(t) 落到某一刻 }
export function mount(api) {
  const { P, tune } = api;
  let mode = null;            // null | 'pin' | 'free' | 'move' | 'text'
  let notes = [];
  let cam = null;             // 镜头（camera.js），下面面板建好时挂上

  /* ---------- 层 ---------- */
  const layer = el('div', 'direct-layer');           // 钉备注和自由镜头时接住点击和拖动
  const pins = el('div', 'direct-pins');             // 在这个位置写过的备注的标记
  const shell = el('aside', 'direct-panel');
  const banner = el('div', 'direct-banner');
  document.body.append(pins, layer, shell, banner);
  document.body.classList.add('is-directing');

  const setBanner = (text) => { banner.textContent = text || ''; banner.hidden = !text; };
  let toastTimer = 0;
  const toast = (text) => { setBanner(text); clearTimeout(toastTimer); toastTimer = setTimeout(() => setBanner(modeHint()), 1600); };
  const modeHint = () => mode === 'pin' ? '备注 · 点任何地方写一条 · Esc 退出'
    : mode === 'free' ? '自由镜头 · 拖动旋转 · 右键拖动平移 · 滚轮推拉 · Enter 存为这一刻的镜头 · ⌘Z 撤销 · Esc 退出'
    : !mode && cam && cam.dirty() ? cam.hint()
    : mode === 'move' ? '移动 · 点任何文字或按钮再拖动 · 框上的“复位”放回原处 · ⌘Z 撤销 · Esc 退出'
    : mode === 'text' ? '文字 · 点任何文字改写或改样式 · 拖动移动 · ⌘Z 撤销 · Esc 退出' : '';

  /* ---------- 面板 ---------- */
  const panel = mountPanel(shell);
  const pane = new Pane({ container: panel.body });
  const status = { where: '' };
  const readout = pane.addBinding(status, 'where', { readonly: true, label: '现在' });
  const pinBtn = pane.addButton({ title: '写备注   N' });
  const freeBtn = pane.addButton({ title: '自由镜头   C' });
  const moveBtn = pane.addButton({ title: '移动   M' });
  const textBtn = pane.addButton({ title: '改文字   T' });
  pane.addButton({ title: '撤销上一步（移动、改写、滑块、镜头）   ⌘Z' }).on('click', () => undo());
  pinBtn.on('click', () => setMode(mode === 'pin' ? null : 'pin'));
  freeBtn.on('click', () => setMode(mode === 'free' ? null : 'free'));
  moveBtn.on('click', () => setMode(mode === 'move' ? null : 'move'));
  textBtn.on('click', () => setMode(mode === 'text' ? null : 'text'));

  // 镜头：看、改、存这一刻的镜头（camera.js）。自由镜头也在那里
  cam = mountCamera({ P, tune, pane, layer, api, toast, refreshBanner: () => setBanner(modeHint()), pushUndo: pushCameraUndo, saveTune });

  // 滑块、开关和颜色，按 schema.js 生成
  for (const group of SCHEMA) {
    const folder = pane.addFolder({ title: group.title, expanded: false });
    for (const [key, label, min, max, step] of group.rows) {
      folder.addBinding(tune.values, key, min == null ? { label } : typeof min === 'object' ? { label, options: min } : { label, min, max, step });
    }
    if (group.reload) folder.addButton({ title: '存好并刷新页面' }).on('click', async () => {
      clearTimeout(tuneTimer); await post('tune', tuneToSave()).catch(() => {}); location.reload();
    });
    folder.addButton({ title: '这一组恢复默认' }).on('click', () => {
      // 手一滑就会丢掉调好的设置，所以复位也能撤销
      const before = group.rows.map(([key]) => [key, tune.values[key]]);
      for (const [key] of group.rows) tune.values[key] = committed[key] = TUNE_DEFAULTS[key];
      quiet(() => pane.refresh()); P.retune(tune.values); saveTune();
      past.push(() => { for (const [key, value] of before) tune.values[key] = committed[key] = value; quiet(() => pane.refresh()); P.retune(tune.values); saveTune(); });
      setTimeout(() => toast(`${group.title}已恢复默认 · ⌘Z 可以找回`), 400);
    });
  }
  const layoutFolder = pane.addFolder({ title: '版面和文字（移动、改文字）', expanded: false });
  layoutFolder.addButton({ title: '选中的块回到原位' }).on('click', () => { if (mode !== 'move') setMode('move'); mover.resetPicked(); });
  layoutFolder.addButton({ title: '显示隐藏的东西' }).on('click', () => mover.showHidden());
  layoutFolder.addButton({ title: '版面和文字全部恢复原样' }).on('click', () => { mover.resetAll(); texter.resetAll(); saveLayout(); });

  let tuneTimer = 0;
  function saveTune() {
    clearTimeout(tuneTimer);
    tuneTimer = setTimeout(() => post('tune', tuneToSave()).then(() => toast('已保存')).catch((e) => toast('没存上：' + e.message)), 300);
  }
  // 滑块的每一次改动也能撤销：松手（或输完数字）时记下改之前的值
  const committed = { ...tune.values };
  const reloadKeys = new Set(SCHEMA.filter((g) => g.reload).flatMap((g) => g.rows.map((r) => r[0])));
  let restoring = false;
  const quiet = (fn) => { restoring = true; try { fn(); } finally { restoring = false; } };
  pane.on('change', (ev) => {
    const key = ev.target.key;
    if (key === 'where' || CAM_KEYS.has(key) || restoring || !(key in tune.values)) return;
    P.retune({ [key]: ev.value }); saveTune();
    if (reloadKeys.has(key) && ev.last) setTimeout(() => toast('这一项刷新页面后生效（组里有“存好并刷新页面”）'), 400);
    if (ev.last && committed[key] !== ev.value) {
      const old = committed[key]; committed[key] = ev.value;
      past.push(() => { tune.values[key] = committed[key] = old; quiet(() => pane.refresh()); P.retune({ [key]: old }); saveTune(); });
    }
  });

  const list = el('ol', 'direct-notes');
  const listHead = el('p', 'direct-notes__head');
  panel.body.append(listHead, list);

  /* ---------- 工具切换 ---------- */
  function setMode(next, pose) {
    if (mode === 'free' && next !== 'free') cam.stopFree();
    mode = next;
    if (mode === 'free') cam.startFree(pose);
    layer.dataset.mode = mode === 'move' || mode === 'text' ? '' : mode || '';
    texter.set(mode === 'text');
    mover.set(mode === 'move');
    if (mode === 'move' || mode === 'text') layoutFolder.expanded = true;
    pinBtn.title = mode === 'pin' ? '停止写备注   Esc' : '写备注   N';
    freeBtn.title = mode === 'free' ? '回到滚动镜头   Esc' : '自由镜头   C';
    moveBtn.title = mode === 'move' ? '停止移动   Esc' : '移动   M';
    textBtn.title = mode === 'text' ? '停止改文字   Esc' : '改文字   T';
    setBanner(modeHint());
    drawPins();
  }

  /* ---------- 备注 ---------- */
  const currentCamera = () => cam.current();

  // 截下 3D 画面，在点的位置画一个红圈
  function capture(x, y) {
    const out = P.capture(1600), g = out.getContext('2d');
    const b = P.canvas.getBoundingClientRect();
    const px = (x - b.left) / b.width * out.width, py = (y - b.top) / b.height * out.height, r = 18 * out.width / 1600 + 8;
    g.lineWidth = r / 4; g.strokeStyle = '#ff3b6b'; g.beginPath(); g.arc(px, py, r, 0, Math.PI * 2); g.stroke();
    g.beginPath(); g.moveTo(px - r * 1.8, py); g.lineTo(px - r, py); g.moveTo(px + r, py); g.lineTo(px + r * 1.8, py);
    g.moveTo(px, py - r * 1.8); g.lineTo(px, py - r); g.moveTo(px, py + r); g.lineTo(px, py + r * 1.8); g.stroke();
    return out.toDataURL('image/jpeg', 0.86);
  }

  let draft = null;
  layer.addEventListener('click', (e) => {
    if (mode !== 'pin' || draft) return;
    const x = e.clientX, y = e.clientY;
    const i = P.pick(x, y), s = i >= 0 ? api.sections[i] : null;
    const k = api.stage();
    const context = {
      stage: { index: k, name: api.stages[k] },
      scrollT: round(P.t, 4), story: round(P.storyT(), 4),
      target: s ? { id: s.id, title: `切片 ${s.no} ${s.name}`, kind: 'slice' } : null,
      scrollY: Math.round(scrollY), viewport: [innerWidth, innerHeight],
      point: [Math.round(x), Math.round(y)], camera: currentCamera(), freeCamera: cam.dirty(),
    };
    openDraft(x, y, context, capture(x, y));
  });

  function openDraft(x, y, context, image) {
    const box = el('form', 'direct-draft');
    const about = el('p', 'direct-draft__about', [context.stage.name, context.target?.title].filter(Boolean).join(' · '));
    const text = el('textarea'); text.rows = 3; text.placeholder = '这里要改什么？';
    const row = el('div', 'direct-draft__row');
    const cancel = el('button', null, '取消'); cancel.type = 'button';
    const save = el('button', 'is-primary', '保存  ⏎'); save.type = 'submit';
    row.append(cancel, save); box.append(about, text, row);
    box.style.left = Math.min(x + 14, innerWidth - 300) + 'px';
    box.style.top = Math.min(y + 14, innerHeight - 170) + 'px';
    document.body.append(box);
    draft = box; text.focus();
    const close = () => { box.remove(); draft = null; };
    cancel.addEventListener('click', close);
    text.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); box.requestSubmit(); }
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
    });
    box.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!text.value.trim()) return close();
      save.disabled = true;
      try {
        const note = await post('note', { note: { text: text.value.trim(), ...context }, shot: image });
        notes.push(note); renderList(); drawPins(); toast(`备注 ${note.id} 已保存`);
      } catch (err) { toast('没存上：' + err.message); }
      close();
    });
  }

  function drawPins() {
    pins.replaceChildren();
    if (mode === 'free') return;
    for (const n of notes) {
      if (n.status !== 'open' || n.freeCamera || !n.point) continue;
      if (n.story != null ? Math.abs(n.story - P.storyT()) > 0.002 : Math.abs(n.scrollY - scrollY) > 24) continue;
      const p = el('span', 'direct-pin', String(n.id));
      p.style.left = n.point[0] / n.viewport[0] * innerWidth + 'px';
      p.style.top = n.point[1] / n.viewport[1] * innerHeight + 'px';
      p.title = n.text; pins.append(p);
    }
  }
  addEventListener('scroll', drawPins, { passive: true });
  addEventListener('resize', drawPins);

  /* ---------- 备注列表 ---------- */
  function renderList() {
    const open = notes.filter((n) => n.status === 'open').length;
    const asked = notes.filter((n) => n.status === 'question').length;
    listHead.textContent = notes.length ? `备注 · ${open} 条待改` + (asked ? ` · ${asked} 条等你回答` : '') : '还没有备注。按 N，然后点要改的地方。改完的备注会自己消失。';
    list.replaceChildren(...notes.slice().reverse().map((n) => {
      const li = el('li', n.status === 'open' ? '' : n.status === 'question' ? 'is-question' : 'is-done');
      const go = el('button', 'direct-notes__go');
      go.append(el('b', null, n.id), el('span', null, n.text), el('small', null, n.status === 'open' ? n.stage?.name || '' : n.status === 'question' ? 'Claude 问你' : '已完成'));
      if (n.reply) go.append(el('em', 'direct-notes__reply', n.reply));
      go.addEventListener('click', () => showNote(n));
      const del = el('button', 'direct-notes__del', '×'); del.title = '删除这条备注';
      del.addEventListener('click', async () => {
        await post('note-delete', { id: n.id }); notes = notes.filter((m) => m !== n); renderList(); drawPins();
      });
      li.append(go, del); return li;
    }));
  }
  function showNote(n) {
    if (cam.dirty()) return toast('先存或放弃改动（Enter / Esc）');
    setMode(null);
    // 窗口高度和滚动节奏都可能变。旧备注没有剧情时间时才用当时的像素位置。
    if (n.story != null) api.land(n.story); else api.goTo(n.scrollY);
    if (n.freeCamera && n.camera) setMode('free', n.camera);
    drawPins();
  }
  async function loadNotes() {
    notes = await (await fetch('/__direct/notes')).json(); renderList(); drawPins();
  }
  // Claude 改完会删掉备注：回到这个窗口时重新读一遍
  addEventListener('focus', () => loadNotes().catch(() => {}));

  /* ---------- 撤销（移动、改文字、复位） ---------- */
  const shape = () => JSON.stringify({ layout: tune.layout, text: tune.text, copy: tune.copy || {} });
  const past = []; let present = shape();
  let camUndo = null, camAt = 0;
  // 镜头的撤销（备注 1：“一次只能撤回一小点”）。连着做的调整——滚轮一格一格推拉、拖一下再拖一下、
  // 滑块来回拨——只要中间停顿不超过 1.5 秒，就合成一步：⌘Z 一次回到这一串调整开始之前。
  // 存、放弃、回到内置镜头各是单独的一步（tweak = false）。
  function pushCameraUndo(fn, tweak) {
    const now = performance.now();
    if (!tweak || past.at(-1) !== camUndo || now - camAt > 1500) { past.push(fn); camUndo = tweak ? fn : null; }
    camAt = now;
  }
  function saveLayout() {
    const now = shape();
    if (now !== present) { past.push(present); if (past.length > 400) past.shift(); present = now; }
    saveTune();
  }
  function undo() {
    camUndo = null;
    const back = past.pop();
    if (!back) return toast('没有可以撤销的');
    if (typeof back === 'function') { back(); setTimeout(() => toast('已撤销'), 400); return; }
    const was = JSON.parse(back);
    tune.copy ||= {};
    for (const key of ['layout', 'text', 'copy']) { for (const k of Object.keys(tune[key])) delete tune[key][k]; Object.assign(tune[key], was[key] || {}); }
    present = back; applyLayout(); dispatchEvent(new Event('qiemian:copy')); saveTune(); toast('已撤销');
    requestAnimationFrame(() => { mover.refresh(); texter.refresh(); });
  }
  addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'z' || e.target.closest?.('input, textarea, select, [contenteditable]')) return;
    e.preventDefault(); undo();
  }, true);

  /* ---------- 快捷键 ---------- */
  addEventListener('keydown', (e) => {
    if (e.target.closest?.('input, textarea, select, [contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return;
    const key = e.key.toLowerCase();
    if (key === 'n') setMode(mode === 'pin' ? null : 'pin');
    else if (key === 'c') setMode(mode === 'free' ? null : 'free');
    else if (key === 'm') setMode(mode === 'move' ? null : 'move');
    else if (key === 't') setMode(mode === 'text' ? null : 'text');
    else if (key === 'h') toggle();
    else if (e.key === 'Escape' && mode && !draft) setMode(null);
    else if (e.key === 'Escape' && !draft && cam.dirty()) cam.discard();
    else if (e.key === 'Enter' && !draft && !e.target.closest?.('.direct-panel button') && cam.dirty() && (!mode || mode === 'free')) cam.save();
    else return;
    e.preventDefault(); e.stopImmediatePropagation();
  }, true);

  // 面板开着时显示阶段按钮（style.css 里 body.is-directing），H 或左下角的按钮收起
  function toggle(show = shell.hidden) {
    shell.hidden = !show;
    document.body.classList.toggle('is-directing', show);
    if (show) panel.place(); else setMode(null);
  }

  /* ---------- 读数、备注 ---------- */
  setInterval(() => {
    const k = api.stage(), u = P.storyT();
    const where = `${api.stages[k]} · ${Math.round(P.t * 100)}%${tune.cams.some((c) => Math.abs(c[0] - u) < 0.006) ? ' · 自定镜头' : ''}`;
    if (status.where !== where) { status.where = where; readout.refresh(); drawPins(); }
  }, 250);

  loadNotes().then(() => {
    // ?direct&note=3 直接打开那条备注的画面
    const wanted = Number(new URLSearchParams(location.search).get('note'));
    const n = wanted && notes.find((m) => m.id === wanted);
    if (n) setTimeout(() => showNote(n), 600);
  }).catch(() => { listHead.textContent = '连不上开发服务器的 /__direct，备注读不到。'; });
  const mover = mountMover({ tune, save: saveLayout, toast });
  const texter = mountTextEditor({ tune, save: saveLayout, toast });
  setMode(null);
  return { setMode, toggle };
}
