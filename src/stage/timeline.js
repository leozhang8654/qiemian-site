// 时间轴：剧情时间 T（0…1）。所有画面状态都是 T 的纯函数，
// 所以快滚、倒滚、跳转都不会留下矛盾的状态。页面（main.js）和场景（world.js）共用这一份。
// 滚动进度和 T 大体是一回事，出窗、城市、重构和玻璃分段放慢（见文件末尾的 PACE）。
export const SEG = {
  room: [0.0, 0.13],    // 房间里：人坐在城市里
  exit: [0.13, 0.27],   // 镜头穿过玻璃退出去，升到空中
  city: [0.27, 0.37],   // 夜里的大都市，停下来看
  scan: [0.37, 0.6],    // 扫描波从房间向外扩散：实体 → 素模 → 结构 → 白绿线框
  data: [0.6, 0.645],   // 只剩建筑轮廓和窗格，停一下
  morph: [0.645, 0.82], // 楼板与转角离开街区，重组成同一个坐着的人
  figure: [0.82, 0.865], // 重组完成，停一下
  slice: [0.865, 0.96], // 玻璃一块块砸下来把他切开，然后拉开
  rest: [0.96, 1.0],    // 停在切面上
};

// 五个章节：右侧导航、键盘 1–5、「跳到切面」都用它。at 是跳转时落在哪一刻。
export const CHAPTERS = [
  { id: 'room', no: '01', name: '房间', line: '有人坐在城市里。', from: SEG.room[0], to: SEG.exit[1], at: 0 },
  { id: 'city', no: '02', name: '城市', line: '城市在窗外醒着。', from: SEG.city[0], to: SEG.city[1], at: 0.325 },
  { id: 'scan', no: '03', name: '转化', line: '看久了，它开始松动。', from: SEG.scan[0], to: SEG.data[1], at: 0.435 },
  { id: 'figure', no: '04', name: '重构', line: '城市，就是这个人。', from: SEG.morph[0], to: SEG.figure[1], at: 0.845 },
  { id: 'slice', no: '05', name: '切面', line: '切开，才看得见。', from: SEG.slice[0], to: 1.0001, at: 1 },
];

export const chapterAt = (t) => { let i = 0; for (let k = 0; k < CHAPTERS.length; k++) if (t >= CHAPTERS[k].from) i = k; return i; };

export const clamp01 = (x) => Math.min(1, Math.max(0, x));
export const lerp = (a, b, t) => a + (b - a) * t;
export const sstep = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
// 在一段里走了多少（0…1），不做缓动
export const within = (seg, t) => clamp01((t - seg[0]) / (seg[1] - seg[0]));
// 跟着目标走的缓动：临界阻尼的弹簧。起步和停下都没有速度的突变，也不会冲过头；结果和刷新率无关。
// [位置, 速度] = follow(位置, 速度, 目标, 落后目标几秒, 帧间隔, 最快速度)
export function follow(x, v, goal, lag, dt, most = Infinity) {
  if (!(dt > 0)) return [x, v];
  const w = 2 / Math.max(0.01, lag), d = Math.max(-most * lag, Math.min(most * lag, x - goal)), e = Math.exp(-w * dt), k = (v + w * d) * dt;
  const nx = x - d + (d + k) * e, nv = (v - w * k) * e;
  return (goal - x) * (nx - goal) > 0 ? [goal, 0] : [nx, nv];
}
export const easeOut = (x) => 1 - Math.pow(1 - x, 3);

// 切开这一段里，前 CUT 是玻璃一块接一块落下（figure.js 的 layout），之后才拉开
export const CUT = 0.62;

// 滚动的快慢。[从, 到, 倍数]，按时间先后排。仅改变切片两段的滚动距离。
export const SLICE_PACE = { glass: 2.7, spread: 1.5 };
const openAt = lerp(...SEG.slice, CUT);
export const PACE = [
  [...SEG.exit, 1.93], [...SEG.city, 1.35], [...SEG.morph, 1.65],
  [SEG.slice[0], openAt, SLICE_PACE.glass], [openAt, SEG.slice[1], SLICE_PACE.spread],
];
const cum = (t) => PACE.reduce((s, [a, b, k]) => s + (k - 1) * clamp01((t - a) / (b - a)) * (b - a), t);
export let SCROLL_LEN = cum(1);                                     // 整条时间轴折合几份滚动（不放慢的话是 1）
// Direct 的「玻璃 · 滚动放慢几倍」：改了返回 true，main.js 据此重设页面长度
export function setPace(glass, morph, spread, exit) {
  const previous = SCROLL_LEN;
  for (const [i, k] of [[0, exit], [2, morph], [3, glass], [4, spread]]) if (Number.isFinite(k) && k > 0) PACE[i][2] = k;
  SCROLL_LEN = cum(1);
  return SCROLL_LEN !== previous;
}
export const scrollOf = (t) => cum(clamp01(t)) / SCROLL_LEN;        // 剧情时间 → 滚动进度
export function storyOf(s) {                                        // 滚动进度 → 剧情时间
  let c = clamp01(s) * SCROLL_LEN, t0 = 0;                          // c：还剩几份滚动；t0：已经走到的剧情时间
  for (const [a, b, k] of PACE) {
    if (c <= a - t0) return t0 + c;                                 // 在这一段放慢之前就停下了
    c -= a - t0;
    if (c <= (b - a) * k) return a + c / k;                         // 停在放慢的这一段里
    c -= (b - a) * k; t0 = b;
  }
  return Math.min(1, t0 + c);
}
