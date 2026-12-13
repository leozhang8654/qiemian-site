// 在 Direct mode 里手动做的改动，应用到页面上：用 Move 工具移动、缩放或隐藏的块（tune.layout），
// 用 Text 工具改写或改样式的文字（tune.text）。偏移用视口单位存，换了屏幕尺寸也在原来的相对位置。
// 正式网站也用这个文件。
import { tune } from './tune.js';

// 程序填进去的文字：有改写就用改写，没有就用原文。正式网站也用
export const copy = (key, fallback) => tune.copy?.[key] ?? fallback;

export const FONTS = { sans: '"Noto Sans SC",system-ui,sans-serif', serif: '"Noto Serif SC",serif', mono: 'ui-monospace,Menlo,monospace' };
let sheet;
const original = new Map(); // 选择器 → 元素和它改写前的内容

// 文字按纯文本存：*词* 是斜体，换行就是换行。不会被当成 HTML。
export function writeText(el, text) {
  el.replaceChildren(...text.split('\n').flatMap((line, i) => {
    const parts = line.split(/\*([^*]+)\*/).map((part, j) => (j % 2 ? Object.assign(document.createElement('em'), { textContent: part }) : part)).filter((part) => part !== '');
    return i ? [document.createElement('br'), ...parts] : parts;
  }));
}
export function readText(el) {
  return [...el.childNodes].map((n) => (n.nodeType === 3 ? n.textContent : n.tagName === 'BR' ? '\n' : n.tagName === 'EM' ? `*${n.textContent}*` : n.textContent)).join('').replace(/[ \t]+/g, ' ').trim();
}

export function applyLayout() {
  sheet ||= document.head.appendChild(document.createElement('style'));
  const rules = Object.entries(tune.layout || {}).map(([selector, v]) =>
    `${selector}{translate:${v.x || 0}vw ${v.y || 0}vh;scale:${v.s ?? 1};${v.hidden ? 'visibility:hidden;' : ''}}`);
  for (const [selector, v] of Object.entries(tune.text || {})) {
    rules.push(`${selector}{${v.size && v.size !== 1 ? `zoom:${v.size};` : ''}${FONTS[v.font] ? `font-family:${FONTS[v.font]} !important;` : ''}${v.weight ? `font-weight:${v.weight} !important;` : ''}${v.italic == null ? '' : `font-style:${v.italic ? 'italic' : 'normal'} !important;`}}`);
    if (v.text == null) continue;
    const el = original.get(selector)?.el || document.querySelector(selector);
    if (!el) continue;
    if (!original.has(selector)) original.set(selector, { el, nodes: [...el.childNodes].map((n) => n.cloneNode(true)) });
    if (readText(el) !== v.text) writeText(el, v.text);
  }
  // 改写被撤掉的文字回到页面原来的内容
  for (const [selector, { el, nodes }] of original) {
    if (tune.text?.[selector]?.text != null) continue;
    el.replaceChildren(...nodes); original.delete(selector);
  }
  sheet.textContent = rules.join('\n');
}
