// Direct 的镜头：看这一刻的取景，用滑块或自由镜头改，存成这一刻的关键帧。每一步都可以 ⌘Z。
//
// 镜头是剧情时间上的关键帧（world.js 的 keys0，加上 tune.cams 里负责人存的），中间插值。
// 改动先是一份「草稿」：画面立刻跟着变，但时间轴上的镜头还没动；Enter 存进 tune.cams，Esc 放弃。
// 草稿用「绕看向点」的说法：方位、俯仰、距离、视野角，加上看向点本身——从房间（几米）到城市（几公里）都好调。
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const NEAR = 0.006;   // 剧情时间相差不到这么多的关键帧算同一个时刻（与 world.js 的 rebuildKeys 一致）
const ON_KEY = 0.002; // 这么近就算「停在关键帧上」
const r3 = (v) => Math.round(v * 1000) / 1000;
const deg = (r) => (r * 180) / Math.PI, rad = (d) => (d * Math.PI) / 180;
const clone = (v) => (v ? [[...v[0]], [...v[1]], v[2]] : null);
const nice = (v) => { const p = 10 ** Math.floor(Math.log10(v)); const m = v / p; return p * (m < 2 ? 1 : m < 5 ? 2 : 5); };
export const CAM_KEYS = new Set(['camInfo', 'camAz', 'camEl', 'camDist', 'camFov', 'camX', 'camY', 'camZ']);

export function mountCamera({ P, tune, pane, layer, api, toast, refreshBanner, pushUndo, saveTune }) {
  const camAt = (u) => tune.cams.findIndex((c) => Math.abs(c[0] - u) < NEAR);
  let draft = null;       // [位置, 看向, 视野角]：改了还没存的镜头；null = 跟着时间轴走
  let free = null;        // 自由镜头，独立于取景滑块的拖动
  let syncing = false;    // 程序在刷新滑块，不算改动
  let dragFrom;           // 这一次拖动开始前的草稿（撤销回到这里）；undefined = 不在拖动
  const S = { camInfo: '', camAz: 0, camEl: 0, camDist: 1, camFov: 30, camX: 0, camY: 0, camZ: 0 };

  /* ---------- 面板 ---------- */
  const folder = pane.addFolder({ title: '镜头（这一刻）', expanded: true });
  const readout = folder.addBinding(S, 'camInfo', { readonly: true, label: '现在' });
  folder.addButton({ title: '◀ 上一个关键帧' }).on('click', () => hop(-1));
  folder.addButton({ title: '下一个关键帧 ▶' }).on('click', () => hop(1));
  const SLIDER_AT = 3;     // 取景那一组在这个文件夹里的位置（重建时放回原处）
  let sliders = folder.addFolder({ title: '取景', expanded: true });
  let range = null;        // 滑块的范围是按当时的距离定的：{ d, x, y, z }
  folder.addButton({ title: '存为这一刻的镜头   Enter' }).on('click', () => save());
  folder.addButton({ title: '放弃改动   Esc' }).on('click', () => discard());
  folder.addButton({ title: '这一刻回到内置镜头' }).on('click', () => backToBuiltIn());

  function buildSliders() {
    sliders.dispose();
    sliders = folder.addFolder({ title: '取景 · 拖动就改，Enter 存', expanded: true, index: SLIDER_AT });
    const d = S.camDist, w = Math.max(1, d * 0.9), sd = nice(d / 400), sx = nice(w / 300);
    range = { d, x: S.camX, y: S.camY, z: S.camZ, w };
    const rows = [
      ['camAz', '方位（绕着转）', -180, 180, 0.1],
      ['camEl', '俯仰', -89, 89, 0.1],
      ['camDist', '距离（米）', d / 6, d * 4, sd],
      ['camFov', '视野角', 8, 90, 0.1],
      ['camX', '看向 · 东西', S.camX - w, S.camX + w, sx],
      ['camY', '看向 · 高度', S.camY - w, S.camY + w, sx],
      ['camZ', '看向 · 南北', S.camZ - w, S.camZ + w, sx],
    ];
    for (const [key, label, min, max, step] of rows) sliders.addBinding(S, key, { label, min, max, step }).on('change', (ev) => slide(ev));
  }
  const fits = () => range && S.camDist > range.d / 6 && S.camDist < range.d * 4 && S.camDist > range.d / 2.5 && S.camDist < range.d * 2.5
    && ['x', 'y', 'z'].every((k) => Math.abs(S['cam' + k.toUpperCase()] - range[k]) < range.w * 0.9);

  // 取景 → 滑块
  function show(v) {
    const [p, l, f] = v, dx = p[0] - l[0], dy = p[1] - l[1], dz = p[2] - l[2], d = Math.hypot(dx, dy, dz) || 1e-6;
    Object.assign(S, { camAz: deg(Math.atan2(dx, dz)), camEl: deg(Math.asin(Math.max(-1, Math.min(1, dy / d)))), camDist: d, camFov: f, camX: l[0], camY: l[1], camZ: l[2] });
    syncing = true;
    if (!fits()) buildSliders(); else sliders.refresh();
    syncing = false;
  }
  // 滑块 → 取景
  const fromSliders = () => {
    const a = rad(S.camAz), e = rad(S.camEl), d = S.camDist;
    return [[S.camX + d * Math.cos(e) * Math.sin(a), S.camY + d * Math.sin(e), S.camZ + d * Math.cos(e) * Math.cos(a)], [S.camX, S.camY, S.camZ], S.camFov];
  };

  /* ---------- 草稿 ---------- */
  function put(v) {               // 让画面显示 v（草稿或时间轴上的镜头）
    if (free) {
      free.cam.position.fromArray(v[0]); free.controls.target.fromArray(v[1]);
      free.cam.fov = v[2]; free.controls.update(); free.cam.updateMatrixWorld();
    }
    P.view(draft || free ? v : null);
  }
  function setDraft(v) {          // 撤销、放弃都走这里
    draft = clone(v);
    const shown = draft || free?.origin || P.timelineView();
    put(shown); show(shown); info(); refreshBanner();
  }
  function slide(ev) {
    if (syncing) return;
    if (dragFrom === undefined) dragFrom = clone(draft);
    draft = fromSliders(); put(draft);
    if (ev.last) { const from = dragFrom; dragFrom = undefined; pushUndo(() => setDraft(from), true); }
    info(); refreshBanner();
  }

  function save() {
    if (!draft) return toast('镜头没有改动');
    const u = Math.round(P.storyT() * 1e4) / 1e4, key = [u, draft[0].map(r3), draft[1].map(r3), Math.round(draft[2] * 100) / 100];
    const before = structuredClone(tune.cams), was = clone(draft);
    const i = camAt(u); if (i >= 0) tune.cams[i] = key; else tune.cams.push(key);
    tune.cams.sort((a, b) => a[0] - b[0]);
    if (free) free.origin = null;
    draft = null; P.retune({ cams: tune.cams }); saveTune(); setDraft(null);
    pushUndo(() => { tune.cams = before; P.retune({ cams: tune.cams }); saveTune(); setDraft(was); });
    info(); refreshBanner(); toast(`已存为剧情时间 ${u} 的镜头 · ⌘Z 撤销`);
  }
  function discard() {
    if (!draft) return toast('镜头没有改动');
    const was = clone(draft); setDraft(null);
    pushUndo(() => setDraft(was)); toast('镜头改动已放弃 · ⌘Z 找回');
  }
  function backToBuiltIn() {
    if (draft) return toast('先存或放弃改动（Enter / Esc）');
    const i = camAt(P.storyT());
    if (i < 0) return toast('这一刻用的就是内置镜头');
    const before = structuredClone(tune.cams);
    tune.cams.splice(i, 1); P.retune({ cams: tune.cams }); saveTune(); setDraft(null);
    pushUndo(() => { tune.cams = before; P.retune({ cams: tune.cams }); saveTune(); setDraft(null); });
    toast('这一刻回到内置镜头 · ⌘Z 找回');
  }
  // 跳到上一个 / 下一个关键帧：改镜头最好落在关键帧上，免得多出一堆夹在中间的关键帧
  function hop(dir) {
    if (draft) return toast('镜头改了还没存：Enter 存，Esc 放弃');
    const t = P.storyT(), ks = P.keys;
    const k = dir > 0 ? ks.find((x) => x.t > t + ON_KEY) : [...ks].reverse().find((x) => x.t < t - ON_KEY);
    if (!k) return toast(dir > 0 ? '后面没有关键帧了' : '前面没有关键帧了');
    api.land(k.t); setTimeout(() => { setDraft(null); }, 60);
  }

  /* ---------- 自由镜头：拖动、平移、双指缩放各记一步 ---------- */
  // OrbitControls 为每个 wheel 消息都发一对 start/end。标记滚轮，交给撤销栈合并连续的推拉。
  layer.addEventListener('wheel', () => {
    if (free && free.before === undefined) free.wheel = true;
  }, { capture: true, passive: true });

  function startFree(pose) {
    const v = pose ? [pose.pos, pose.look, pose.fov ?? P.getView()[2]] : draft || P.getView();
    const cam = P.camera.clone(); cam.position.fromArray(v[0]);
    // 编辑时让镜头跟手，避免松手后的惯性又把刚撤销的取景写回草稿。
    const controls = new OrbitControls(cam, layer);
    free = { cam, controls, origin: pose ? v : null, wheel: false };
    put(v); show(v);
    controls.addEventListener('start', () => {
      if (free.before === undefined) free.before = clone(draft);   // 双指进出会重复派发 start
    });
    controls.addEventListener('end', () => {
      const from = free.before; free.before = undefined;
      if (from !== undefined && JSON.stringify(from) !== JSON.stringify(draft)) pushUndo(() => setDraft(from), true);
      free.wheel = false;
    });
    controls.addEventListener('change', () => {
      if (free.before === undefined) return;
      cam.updateMatrixWorld();
      draft = [cam.position.toArray(), controls.target.toArray(), cam.fov];
      P.view(draft); show(draft); info();
    });
  }
  // 退出自由镜头时改动留着（还是草稿），等 Enter 存或 Esc 放弃
  function stopFree() {
    if (!free) return;
    free.controls.dispose(); free = null;
    P.view(draft || null); refreshBanner();
  }

  /* ---------- 读数 ---------- */
  let lastT = -1;
  function info() {
    const t = P.storyT(), k = P.keys.find((x) => Math.abs(x.t - t) < ON_KEY);
    const where = k ? (k.custom ? '自定关键帧' : '内置关键帧') : '两个关键帧之间';
    const text = `${t.toFixed(4)} · ${where}${draft ? ' · 改了没存' : ''}`;
    if (S.camInfo !== text) { S.camInfo = text; readout.refresh(); }
  }
  // 没在改的时候，滑块跟着时间轴上的镜头走
  setInterval(() => {
    const t = P.storyT();
    if (!draft && !free && Math.abs(t - lastT) > 1e-6) { lastT = t; show(P.timelineView()); }
    info();
  }, 250);
  show(P.timelineView());

  return {
    startFree, stopFree, save, discard,
    dirty: () => !!draft,
    current: () => { const v = draft || P.getView(); return { pos: v[0].map(r3), look: v[1].map(r3), fov: v[2] }; },
    hint: () => (draft ? '镜头改了还没存 · Enter 存为这一刻的镜头 · Esc 放弃 · ⌘Z 撤销' : ''),
  };
}
