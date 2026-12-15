// 切片 → 页面。选中的切片被送到显微镜下以后，屏幕上出现的、镜头最后进去的那一页，由这里决定。
// 切片只有编号：no 从 1 数起（去掉的片不算），total 是一共几片。场景和动画都不关心页面是什么，只向这里要一个地址。
//   url    页面的地址。相对地址从网站根目录算（public/ 里的文件、将来的子页面都行）；也可以是完整的网址。
//   title  给读屏软件和浏览器历史的名字
//   ground 可省。这一页的底色（任何 CSS 颜色）。不写的话自己去看：页面的背景色，没有再看 theme-color。不同源的页面看不到，最好写上
//   wait   可省。true = 页面自己说画好了才进去（三维的、要载入模型的页面）：画好时发一句
//          parent.postMessage({ type: 'qiemian:ready' }, '*')。最多等 12 秒
// 页面是平面的还是三维的、深色还是彩色，进去的过程都一样：显微图像一路放大到一个细胞的核，核打开，里面就是这一页。
// 进去以后页面会收到 { type: 'qiemian:arrived' }，离开时收到 { type: 'qiemian:leaving' }：三维的页面可以借此开始、停下动画。
// 自己把滚轮吃掉的页面（比如用滚轮控制镜头的三维页面）滚不回切面，要自己留一个返回的按钮。
// 页面想知道自己是第几片：地址里的 ?n=…&of=…；想要这一片的截面图：监听 message 事件里的 { type: 'qiemian:specimen', image }；
// 想回到切面：parent.postMessage({ type: 'qiemian:back' }, '*')。public/pages/specimen.html 是照这个约定写的临时页面。
// 在那一页的顶上接着往回滚，会滚回切面：靠的是浏览器把滚动传给外层，所以页面的 html、body 不要写 overscroll-behavior: contain / none。
const pad = (n) => String(n).padStart(2, '0');

// 临时页面：每一片都有，内容只有编号和这一片的截面
export const placeholder = (no, total) => ({ url: `pages/specimen.html?n=${no}&of=${total}`, title: `标本 ${pad(no)}` });

export function pageFor(no, total) {
  // TODO(human)：哪一片通向哪一页。现在每一片都去临时页面。
  return placeholder(no, total);
}
