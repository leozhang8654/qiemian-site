// Text 工具：点页面上的任何文字，改写它，调字号、字体、粗细、斜体；拖动可以移动。
// 存进 tune.text（位置存进 tune.layout），由 src/layout.js 应用，正式网站也用。
// 从音乐网站（replay-2026-gallery）的同名工具移植过来。
import { applyLayout, readText, FONTS } from '../layout.js';
import { selectorFor, placeBar, DIRECT_UI } from './move.js';

const WORDS = 'h1, h2, h3, h4, p, li, dt, dd, small, figcaption, blockquote, button, a, b, label, span, i';
const INLINE = new Set(['EM', 'BR']);
const round = (v, d = 2) => Math.round(v * 10 ** d) / 10 ** d;
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

export function mountTextEditor({ tune, save, toast }) {
  tune.text ||= {}; tune.layout ||= {};
  let on = false, hover = null, picked = null, press = null;
  const frame = el('div', 'direct-frame'); frame.hidden = true; const tag = el('span'); frame.append(tag);
  const box = el('form', 'direct-textbox'); box.hidden = true;
  document.body.append(frame, box);

  // 指针下的文字：自己带文字的最小元素
  function wordsAt(x, y) {
    for (const node of document.elementsFromPoint(x, y)) {
      if (node.closest(DIRECT_UI)) return null;
      if (node.tagName === 'CANVAS' || !node.closest('main, dialog')) continue;   // 页面和索引里的所有文字
      let target = INLINE.has(node.tagName) ? node.parentElement : node;
      target = target.closest(WORDS);
      if (!target || !target.textContent.trim() || target.querySelector('h1, h2, h3, p, li, ul, ol')) continue;
      if (getComputedStyle(target).visibility === 'hidden') continue;
      return target;
    }
    return null;
  }
  // 程序填进去的文字带 data-copy：改写存进 tune.copy（main.js 重画时用它），样式照常存 tune.text。
  // 只有 Direct 自己的阶段按钮，和里面还套着别的文字块的容器，不能改写
  const copyKey = (node) => node.closest('[data-copy]')?.dataset.copy || null;
  const fixed = (node) => !!node.closest('#chips') || (!copyKey(node) && [...node.children].some((c) => !INLINE.has(c.tagName)));
  function outline(node) {
    frame.hidden = !node; if (!node) return;
    const r = node.getBoundingClientRect();
    Object.assign(frame.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
    frame.classList.toggle('is-picked', node === picked); placeBar(frame, r);
    tag.textContent = node === picked ? '拖动移动' : '点一下改写 · 拖动移动';
  }
  const commit = () => { applyLayout(); save(); requestAnimationFrame(() => outline(picked || hover)); };
  const entry = () => (tune.text[selectorFor(picked)] ||= {});
  const tidy = (selector) => { const v = tune.text[selector]; if (v && !Object.keys(v).length) delete tune.text[selector]; };

  function field(label, control) { const row = el('label', 'direct-textbox__row'); row.append(el('span', null, label), control); return row; }
  function select(options, value, change) {
    const s = el('select');
    for (const [name, v] of options) { const o = el('option', null, name); o.value = v; s.append(o); }
    s.value = value; s.addEventListener('change', () => change(s.value)); return s;
  }
  function open(node) {
    picked = node; outline(node);
    const selector = selectorFor(node), v = tune.text[selector] || {}, locked = fixed(node);
    const set = (key, value) => { const e = entry(); if (value === '' || value == null) delete e[key]; else e[key] = value; tidy(selector); commit(); };
    box.replaceChildren();
    const key = copyKey(node);
    const words = el('textarea'); words.rows = 3; words.value = key ? (tune.copy?.[key] ?? readText(node)) : (v.text ?? readText(node)); words.disabled = locked;
    words.addEventListener('input', () => {
      if (!key) return set('text', words.value);
      tune.copy ||= {}; if (words.value.trim()) tune.copy[key] = words.value; else delete tune.copy[key];
      dispatchEvent(new Event('qiemian:copy')); commit();
    });
    const size = el('input'); size.type = 'range'; size.min = 0.5; size.max = 2.5; size.step = 0.01; size.value = v.size ?? 1;
    const sizeOut = el('output', null, Math.round((v.size ?? 1) * 100) + '%');
    size.addEventListener('input', () => { sizeOut.textContent = Math.round(size.value * 100) + '%'; set('size', Number(size.value) === 1 ? null : round(Number(size.value))); });
    const sizeRow = el('span', 'direct-textbox__size'); sizeRow.append(size, sizeOut);
    const reset = el('button', null, '恢复原样'); reset.type = 'button';
    reset.addEventListener('click', () => { delete tune.text[selector]; delete tune.layout[selector]; if (key) { delete tune.copy?.[key]; dispatchEvent(new Event('qiemian:copy')); } commit(); open(node); toast('恢复原样'); });
    const done = el('button', 'is-primary', '完成'); done.type = 'button'; done.addEventListener('click', close);
    const place = el('button', null, '位置复位'); place.type = 'button'; place.hidden = !tune.layout[selector];
    place.addEventListener('click', () => { delete tune.layout[selector]; commit(); open(node); toast('回到原来的位置'); });
    const buttons = el('div', 'direct-textbox__buttons'); buttons.append(reset, place, done);
    box.append(
      el('p', 'direct-textbox__about', locked ? '这段文字是程序填进去的，这里只能改它的样子。' : '直接改写。*词* 是斜体，换行就是换行。'),
      words,
      field('字号', sizeRow),
      field('字体', select([['原样', ''], ['黑体（Noto Sans SC）', 'sans'], ['宋体（Noto Serif SC）', 'serif'], ['等宽', 'mono']], v.font || '', (value) => set('font', value))),
      field('粗细', select([['原样', ''], ['细', 300], ['常规', 400], ['中', 500], ['粗', 700], ['特粗', 900]], v.weight || '', (value) => set('weight', value ? Number(value) : null))),
      field('斜体', select([['原样', ''], ['斜体', '1'], ['正体', '0']], v.italic == null ? '' : v.italic ? '1' : '0', (value) => set('italic', value === '' ? null : value === '1'))),
      buttons,
    );
    box.hidden = false;
    const r = node.getBoundingClientRect(), w = 300, h = box.offsetHeight || 300;
    box.style.left = Math.max(8, Math.min(r.left, innerWidth - w - 8)) + 'px';
    box.style.top = (r.bottom + h + 16 < innerHeight ? r.bottom + 12 : Math.max(8, r.top - h - 12)) + 'px';
    if (!locked) words.focus();
  }
  function close() { box.hidden = true; picked = null; outline(hover); }

  const stop = (e) => { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); };
  const inTool = (e) => e.target.closest?.('.direct-panel, .direct-textbox, .direct-open');
  addEventListener('pointerdown', (e) => {
    if (!on || e.button || inTool(e)) return;
    const node = wordsAt(e.clientX, e.clientY);
    stop(e);
    if (!node) return close();
    const v = tune.layout[selectorFor(node)] || {};
    press = { node, x: e.clientX, y: e.clientY, x0: v.x || 0, y0: v.y || 0, moved: false };
  }, true);
  addEventListener('pointermove', (e) => {
    if (!on) return;
    if (press) {
      if (!press.moved && Math.hypot(e.clientX - press.x, e.clientY - press.y) < 5) return;
      press.moved = true; box.hidden = true; picked = press.node;
      const v = (tune.layout[selectorFor(press.node)] ||= { x: 0, y: 0, s: 1 });
      v.x = round(press.x0 + ((e.clientX - press.x) / innerWidth) * 100); v.y = round(press.y0 + ((e.clientY - press.y) / innerHeight) * 100);
      applyLayout(); outline(press.node); return;
    }
    if (inTool(e)) return;
    hover = wordsAt(e.clientX, e.clientY); outline(picked || hover);
  }, true);
  addEventListener('pointerup', () => {
    if (!press) return;
    const { node, moved } = press; press = null;
    if (moved) commit();
    open(node);
  }, true);
  addEventListener('click', (e) => { if (on && !inTool(e)) stop(e); }, true);
  addEventListener('scroll', () => { if (on && picked) close(); }, { passive: true });
  box.addEventListener('submit', (e) => e.preventDefault());
  box.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });

  return {
    set(value) { on = value; document.body.classList.toggle('direct-texting', on); if (!on) { hover = press = null; close(); outline(null); } },
    refresh() { if (picked && !box.hidden) open(picked); else outline(picked || hover); },
    resetAll() { for (const selector of Object.keys(tune.text)) delete tune.text[selector]; for (const k of Object.keys(tune.copy || {})) delete tune.copy[k]; dispatchEvent(new Event('qiemian:copy')); close(); commit(); },
  };
}
