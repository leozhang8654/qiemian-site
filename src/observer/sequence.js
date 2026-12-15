// THE OBSERVER 的时序：选中的切片被送到显微镜下，扫描，屏幕上出现下一页，镜头进屏。
// 和主时间轴一样，一切画面状态都是进度 o（0…1）的纯函数（pose），所以跳过、倒放、Direct 里拖着看都不会留下矛盾的状态。
// 这个文件不碰 three.js 也不碰页面：world.js（画面）、main.js（页面）和测试共用它。
import { clamp01, follow } from '../stage/timeline.js';
export { clamp01 };
const smooth = (x) => x * x * (3 - 2 * x);
// 重的东西：起步慢，停得更慢（最后一段几乎是爬进去的）
const heavy = (x) => { const s = smooth(x); return 1 - Math.pow(1 - s, 1.6); };
// 放大：缓缓起步，然后匀速，一直到底
const dive = (x, a = .25) => (x < a ? x * x / (2 * a) : x - a / 2) / (1 - a / 2);
// 切片在路上：两头都很缓，中间匀速
const glide = (x) => x * x * x * (x * (x * 6 - 15) + 10);

// 刻度固定各机构的相对相位。滚动走到哪，进度就到哪（main.js），这里不按时间播放。
export const TOTAL = 12.7;
// 不紧不慢地滚，大约这么久走完一遍。机位的快慢按它来量（tests/observer-camera.test.js）
export const CRUISE_SECONDS = 15.2;
export const FIRST_PASS = .38;
// 镜下和屏面共用行号。第一程从头到脚，返程连续反向。
export const scanLine = (t) => t <= FIRST_PASS ? t / FIRST_PASS : (1 - t) / (1 - FIRST_PASS);
export const BEATS = {
  pickup: [0, .92],
  gate: [0.05, 0.62],     // 双扇闸退入导轨两侧的夹墙
  carriage: [0.54, 1.82],
  raise: [1.59, 2.32],
  fly: [0.12, 3.92],
  clamp: [3.92, 4.44],
  tilt: [4.42, 5.5],
  retract: [5.36, 6.76],
  shut: [6.53, 6.95],
  power: [5.1, 7.3],      // 回程跟随从高压端传到物镜的通电波
  open: [5.86, 6.97],     // 左右屏蔽罩分开
  lift: [6.97, 7.47],
  focus: [6.99, 7.7],     // 镜芯沿轴线下探
  collect: [7.2, 7.75],   // 两个方向的探测头先后抵达工作距离
  scan: [7.77, 9.97],
  zoom: [8.7, 12.45],     // 屏幕上的图像一路放大：整张截面 → 组织 → 细胞 → 一个核
  lumen: [10.45, 11.3],   // 核打开，里面是下一页
  enter: [9.97, 12.7],
};
export const beat = (name, o) => { const [a, b] = BEATS[name]; return clamp01((o * TOTAL - a) / (b - a)); };
export const at = (name, k = 0) => (BEATS[name][0] + (BEATS[name][1] - BEATS[name][0]) * k) / TOTAL;

// 页面还没载入时，进度停在这里等（停在细胞那一层，不出载入动画）；页面一好就往下走
export const HOLD_AT = at('lumen');
// 从页面返回时，镜头先从屏幕里退到这里，再回到切片
export const LEAVE_TO = at('enter', .54);

// o → 每个机构的位置（都是 0…1，除了 tilt 是弧度）
export function pose(o) {
  o = clamp01(o);
  const clamp = beat('clamp', o), up = smooth(beat('raise', o));   // up：片夹立起来几成
  return {
    pickup: smooth(beat('pickup', o)),
    fly: glide(beat('fly', o)),
    carriage: smooth(beat('carriage', o)) * (1 - heavy(beat('retract', o))),   // 1 = 在栈桥尽头
    gate: smooth(beat('gate', o)) * (1 - smooth(beat('shut', o))),             // 1 = 全开
    clip: 1 - up * (1 - smooth(clamp01(clamp * 2))),                           // 西端的挡块：1 = 合上
    latch: 1 - up * (1 - smooth(clamp01(clamp * 2 - 0.8))),                    // 上沿的压条：1 = 压住
    tilt: (Math.PI / 2) * (1 - up * (1 - heavy(beat('tilt', o)))),             // 片夹：0 = 立着，π/2 = 平放
    lift: smooth(beat('lift', o)),
    power: beat('power', o),
    open: glide(beat('open', o)),
    focus: heavy(beat('focus', o)),
    east: smooth(clamp01(beat('collect', o) * 1.4)),
    south: smooth(clamp01(beat('collect', o) * 1.4 - .4)),
    scan: beat('scan', o),
    line: scanLine(beat('scan', o)),
    zoom: dive(beat('zoom', o)),
    lumen: smooth(beat('lumen', o)),
    enter: smooth(beat('enter', o)),
    inside: heavy(beat('retract', o)),                                         // 切片进了样品舱几成
  };
}

// 状态机。滚动给出目的地（goal），进度 o 带着阻尼跟过去，往前往后都行；手停下，它就停下。
// 每个输入在每种状态下要么有明确的去向，要么被忽略（连点、乱滚都不会让两段动画打架）。
//   idle     在切片上，什么都没开始
//   running  跟着滚动走
//   held     已经滚过 HOLD_AT，页面还没载入，停在那里等
//   page     镜头已经进屏，页面接管；往回滚就退回 running
//   leaving  按了「返回切面」，从页面退出来（这一段按时间走，不听滚动的）
export function createSequencer({ leaveSeconds = 1.6, lag = .2 } = {}) {
  let state = 'idle', o = 0, v = 0, pace = 0, goal = 0, slice = -1, exit = 0;
  const api = {
    get state() { return state; }, get o() { return o; }, get slice() { return slice; }, get goal() { return goal; },
    // 按全程几秒的快慢走；0 = 不限速。滚动从来不限速，和主时间轴的手感一致；只有按了按钮、切片自己飞回来时才用
    set pace(s) { pace = s > 0 ? s : 0; }, set lag(s) { if (s > 0) lag = s; },
    set leaveSeconds(s) { if (s > 0) leaveSeconds = s; },
    // 开始：只有闲着的时候才行
    start(i) { if (state !== 'idle' || !(i >= 0)) return false; slice = i; o = goal = v = 0; state = 'running'; return true; },
    // 滚动位置 → 目的地
    scrub(to) { if (state === 'idle' || state === 'leaving' || !Number.isFinite(to)) return false; goal = clamp01(to); return true; },
    // 直接落到某一刻（Direct 的阶段按钮、备注）
    seek(i, to) { slice = i; v = 0; o = goal = clamp01(to); state = o >= 1 ? 'page' : 'running'; },
    // 跳过：页面好了就直接到底，没好就跳到等待的那一刻，好了再走完
    skip(pageReady = true) {
      if (state !== 'running' && state !== 'held') return false;
      goal = 1; v = 0; if (pageReady) { o = 1; state = 'page'; } else { o = HOLD_AT; state = 'held'; }
      return true;
    },
    // 返回：从页面里退出来；途中取消则立刻回到切片
    back() {
      if (state === 'page') { exit = 0; state = 'leaving'; return true; }
      if (state === 'running' || state === 'held') { api.reset(); return true; }
      return false;
    },
    reset() { state = 'idle'; o = goal = v = 0; slice = -1; },
    // 每一帧。返回这一帧里发生的事：'arrived'（到了页面）、'home'（滚回了起点，切片回到手边）、'left'（从页面退完了）或 null
    tick(dt, pageReady = true) {
      if (state === 'leaving') {
        exit = clamp01(exit + dt / leaveSeconds);
        o = 1 - smooth(exit) * (1 - LEAVE_TO);
        if (exit >= 1) { api.reset(); return 'left'; }
        return null;
      }
      if (state === 'idle') return null;
      const was = state, limit = pageReady ? 1 : Math.max(o, HOLD_AT), to = Math.min(goal, limit);
      // 和主时间轴一样的缓动
      [o, v] = follow(o, v, to, lag, dt, pace ? 1 / pace : Infinity);
      if (Math.abs(to - o) < 1e-4 && Math.abs(v) < 2e-3) { o = to; v = 0; }
      if (o >= 1) { state = 'page'; return was === 'page' ? null : 'arrived'; }
      if (o <= 0 && goal <= 0) { api.reset(); return 'home'; }
      state = o >= limit && goal > limit ? 'held' : 'running';
      return null;
    },
  };
  return api;
}
