// Move 工具：拖动页面上任何一块文字或界面，[ ] 缩放，Delete 隐藏，0 复位。存进 tune.layout。
// 从音乐网站（replay-2026-gallery）的同名工具移植过来。
import { applyLayout } from '../layout.js';

// 能被移动的块。新加的页面文字或控件，把它的选择器加在这里
const BLOCKS = '.top > *, .title, .caption, .chapters, .hint, .end, .sign--go, .slice-note, .observer > *, .bar';
// Direct 自己的界面（面板、框、表单、按钮），工具不去碰它们
export const DIRECT_UI = '.direct-panel, .direct-frame, .direct-textbox, .direct-draft, .direct-banner, .direct-open, .tp-dfwv';
const round = (v, d = 2) => Math.round(v * 10 ** d) / 10 ** d;

export function selectorFor(el) {
  if (el.id) return '#' + CSS.escape(el.id);
  const parts = [];
  let node = el;
  while (node && node !== document.body && !node.id) {
    const index = [...node.parentElement.children].indexOf(node) + 1;
    parts.unshift(`${node.tagName.toLowerCase()}:nth-child(${index})`);
    node = node.parentElement;
  }
  return (node && node.id ? '#' + CSS.escape(node.id) : 'body') + ' > ' + parts.join(' > ');
}

// 框上的说明（和复位按钮）要一直在屏幕里：上面有地方就放上面，否则放下面，再不行放框里
export function placeBar(frame, r) {
  const above = r.top >= 34, under = !above && r.bottom <= innerHeight - 34;
  frame.classList.toggle('is-under', under); frame.classList.toggle('is-inside', !above && !under);
  frame.style.setProperty('--bar-x', Math.max(-4, 8 - r.left) + 'px');
}
const empty = (el) => { const r = el.getBoundingClientRect(); return r.width < 2 || r.height < 2; };

export function mountMover({ tune, save, toast }) {
  tune.layout ||= {};
  let on = false, hover = null, picked = null, drag = null;
  const frame = document.createElement('div'); frame.className = 'direct-frame'; frame.hidden = true;
  const bar = document.createElement('div'); bar.className = 'direct-frame__bar';
  const tag = document.createElement('span'); bar.append(tag); frame.append(bar); document.body.append(frame);
  const back = document.createElement('button'); back.type = 'button'; back.className = 'direct-frame__reset'; back.textContent = '复位'; back.hidden = true; bar.append(back);
  back.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); resetPicked(); }, true);

  function blockAt(x, y) {
    for (const el of document.elementsFromPoint(x, y)) {
      if (el.closest(DIRECT_UI)) return null;
      let block = el.closest(BLOCKS);
      // 自己没有大小的外壳（子元素各自定位）交给指针下的那个子元素，免得一动全动
      if (block && empty(block)) { const child = [...block.children].find((c) => c.contains(el)); block = child && !empty(child) ? child : null; }
      if (!block || block.tagName === 'CANVAS') continue;
      if (getComputedStyle(block).visibility === 'hidden') continue;
      return block;
    }
    return null;
  }
  function outline(el) {
    frame.hidden = !el; if (!el) return;
    const r = el.getBoundingClientRect();
    Object.assign(frame.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
    frame.classList.toggle('is-picked', el === picked); placeBar(frame, r);
    back.hidden = el !== picked || !tune.layout[selectorFor(el)];
    tag.textContent = el === picked ? '拖动移动 · [ ] 缩放 · Delete 隐藏 · 0 复位' : '点一下选中';
  }
  const entry = (el) => (tune.layout[selectorFor(el)] ||= { x: 0, y: 0, s: 1 });
  // 什么都没改的条目删掉，只是点了一下的块不会被碰
  const tidy = () => { for (const [sel, v] of Object.entries(tune.layout)) if (!v.x && !v.y && (v.s ?? 1) === 1 && !v.hidden) delete tune.layout[sel]; };
  const commit = () => { tidy(); applyLayout(); save(); requestAnimationFrame(() => outline(picked || hover)); };
  function resetPicked() {
    if (!picked) return toast('先点一块，再复位');
    delete tune.layout[selectorFor(picked)]; commit(); toast('回到原来的位置');
  }

  const stop = (e) => { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); };
  addEventListener('pointerdown', (e) => {
    if (!on || e.button || e.target.closest?.('.direct-panel, .direct-frame__reset, .direct-open')) return;
    const el = blockAt(e.clientX, e.clientY);
    picked = el; outline(el);
    if (!el) return;
    stop(e);
    const v = tune.layout[selectorFor(el)];
    drag = { el, x: e.clientX, y: e.clientY, x0: v?.x || 0, y0: v?.y || 0, moved: false };
  }, true);
  addEventListener('pointermove', (e) => {
    if (!on) return;
    if (drag) {
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) return;
      drag.moved = true;
      const v = entry(drag.el);
      v.x = round(drag.x0 + ((e.clientX - drag.x) / innerWidth) * 100); v.y = round(drag.y0 + ((e.clientY - drag.y) / innerHeight) * 100);
      applyLayout(); outline(drag.el); return;
    }
    hover = blockAt(e.clientX, e.clientY); outline(picked || hover);
  }, true);
  addEventListener('pointerup', () => { if (drag) { const moved = drag.moved; drag = null; if (moved) commit(); } }, true);
  addEventListener('click', (e) => { if (on && !e.target.closest?.('.direct-panel, .direct-open')) stop(e); }, true);
  addEventListener('scroll', () => { if (on) { picked = null; outline(null); } }, { passive: true });
  addEventListener('keydown', (e) => {
    if (!on || !picked || e.metaKey || e.ctrlKey || e.altKey || e.target.closest?.('input, textarea')) return;
    if (!['[', ']', '0', 'Delete', 'Backspace'].includes(e.key) && !e.key.startsWith('Arrow')) return;
    const v = entry(picked);
    if (e.key === ']') v.s = round(Math.min(3, (v.s ?? 1) * 1.05), 3);
    else if (e.key === '[') v.s = round(Math.max(0.3, (v.s ?? 1) / 1.05), 3);
    else if (e.key === '0') delete tune.layout[selectorFor(picked)];
    else if (e.key === 'Delete' || e.key === 'Backspace') { v.hidden = true; toast('已隐藏。“版面和文字”里的“显示隐藏的东西”可以找回来。'); }
    else if (e.key.startsWith('Arrow')) {
      const step = e.shiftKey ? 1 : 0.1;
      if (e.key === 'ArrowLeft') v.x = round(v.x - step); if (e.key === 'ArrowRight') v.x = round(v.x + step);
      if (e.key === 'ArrowUp') v.y = round(v.y - step); if (e.key === 'ArrowDown') v.y = round(v.y + step);
    } else return;
    stop(e);
    if (v.hidden) picked = null;
    commit();
  }, true);

  return {
    set(value) { on = value; document.body.classList.toggle('direct-moving', on); if (!on) { picked = hover = drag = null; outline(null); } },
    resetPicked,
    refresh() { outline(picked || hover); },
    showHidden() { for (const v of Object.values(tune.layout)) delete v.hidden; commit(); },
    resetAll() { for (const sel of Object.keys(tune.layout)) delete tune.layout[sel]; picked = null; commit(); },
  };
}
