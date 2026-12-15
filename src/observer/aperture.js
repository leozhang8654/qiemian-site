// 从显微图像到下一页：一路放大，放大到一个细胞的核，核打开，里面就是下一页。
// 下一页是什么都行（平面、三维、白底、彩色）：它原样待在洞的后面，这里只管洞有多大、在哪、页面离得多远，不读页面的内容。
// 显微图像（observer-screen.js 的着色器）和真正的网页（main.js 的 clip-path）用同一条轮廓、同一组数，两边才对得上。
// 单位：「屏高」= 屏幕玻璃的高；「页高」= 页面在屏幕上占的那一块的高。不碰 three.js 也不碰页面，测试直接用。
const LOBES = [[3, .07, 1.3], [5, .045, 4.1], [8, .02, 2.2]];   // 核不是正圆：[几瓣, 幅度, 相位]
export const outline = (a) => LOBES.reduce((r, [k, h, p]) => r + h * Math.sin(k * a + p), 1);
const swell = LOBES.reduce((s, [, h]) => s + h, 0);
export const R_MIN = 1 - swell, R_MAX = 1 + swell;
export const GLSL_OUTLINE = `float outline(float a){ return 1.${LOBES.map(([k, h, p]) => ` + ${h.toFixed(4)}*sin(${k.toFixed(1)}*a + ${p.toFixed(2)})`).join('')}; }`;

export const CELLS = 346;       // 整张截面横着排得下多少个细胞
export const NUCLEUS = .3;      // 核的半径（以细胞为单位）

// 放大的两头：从看得见整张截面，到核大得盖住整页。screenAspect：屏幕玻璃的宽高比；page：{ a 页面宽高比, k 页高是几成屏高 }
export function zoomRange(screenAspect, page) {
  const cover = page.k * Math.hypot(page.a, 1) / 2 / R_MIN * 1.03;
  return [Math.max(1, 1 / screenAspect), NUCLEUS / (CELLS * cover)];
}
// 放大到几成（0…1）→ 这一刻的取景。每滚一段就放大同样的倍数，所以看上去一直在匀速往里钻，没有停顿，也从不缩回去。
//   span  屏高对应截面的几成；off  画面中心离焦点多远（截面的坐标，随放大很快归零，所以焦点自己滑到正中）
//   core  核的半径、hole 洞的半径、at 洞的中心，都以屏高计；scale 洞后面那一页的大小（1 = 正好）
export function view({ zoom, lumen }, { range: [s0, s1], focus, page, depth = .62 }) {
  const span = s0 * Math.pow(s1 / s0, zoom), shrink = (span / s0) ** 2;
  const off = [(.5 - focus[0]) * shrink, (.5 - focus[1]) * shrink], core = NUCLEUS / (CELLS * span), hole = core * lumen;
  // 页面在洞的后面，比洞壁远：洞小的时候它也小一点，洞越开越走近。任何时候都盖得住洞，看不见它的边
  const near = Math.min(1, hole * R_MAX / page.k / (Math.min(page.a, 1) / 2));
  return { span, off, core, hole, at: [-off[0] / span, -off[1] / span], scale: 1 - (1 - depth) * (1 - near) ** 2 };
}
// 洞在页面自己的坐标里的轮廓（W × H 像素的一页）。洞已经盖住整页时返回空字符串：不用再裁
export function clipPath({ hole, at, scale }, page, W, H, n = 72) {
  const px = H / page.k / scale, r = hole * px, cx = W / 2 + at[0] * px, cy = H / 2 - at[1] * px;
  if (r * R_MIN * .995 > Math.hypot(W / 2 + Math.abs(cx - W / 2), H / 2 + Math.abs(cy - H / 2))) return '';
  const pts = [];
  for (let i = 0; i < n; i++) { const a = i / n * Math.PI * 2, q = r * outline(a); pts.push(`${(cx + q * Math.cos(a)).toFixed(1)}px ${(cy - q * Math.sin(a)).toFixed(1)}px`); }
  return `polygon(${pts.join(',')})`;
}
