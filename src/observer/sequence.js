// THE OBSERVER 的时序：选中的切片被送到显微镜下，扫描，屏幕上出现下一页，镜头进屏。
// 和主时间轴一样，一切画面状态都是进度 o（0…1）的纯函数（pose），所以跳过、倒放、Direct 里拖着看都不会留下矛盾的状态。
// 这个文件不碰 three.js 也不碰页面：world.js（画面）、main.js（页面）和测试共用它。
export const clamp01 = (x) => Math.min(1, Math.max(0, x));
const smooth = (x) => x * x * (3 - 2 * x);
// 重的东西：起步慢，停得更慢（最后一段几乎是爬进去的）
const heavy = (x) => { const s = smooth(x); return 1 - Math.pow(1 - s, 1.6); };
// 切片在路上：两头都很缓，中间匀速
const glide = (x) => x * x * x * (x * (x * 6 - 15) + 10);

// 节拍，单位是「拍」，一共 TOTAL 拍；一拍多长由 Direct 的「观察 · 全程几秒」决定（默认一拍一秒）。
// 几件事同时进行：切片在路上的时候，闸门已经升起，载物台已经开出来等它。
export const TOTAL = 9;
export const BEATS = {
  gate: [0.1, 0.8],      // 样品舱的闸门升起
  carriage: [0.35, 1.9], // 载物台沿导轨开到栈桥尽头（片夹平放着出闸门：立着过不去）
  raise: [1.5, 2.2],     // 出了闸门，片夹立起来，挡块和压条让开，等着接片
  fly: [0.25, 3.1],      // 切片离开人体，飞到载物台上，顺着槽滑进片夹
  clamp: [3.1, 3.6],     // 挡块合上，压条落下
  tilt: [3.5, 4.65],     // 片夹放平
  retract: [4.45, 5.65], // 载物台退回样品舱
  shut: [5.4, 5.9],      // 闸门落下
  lift: [5.9, 6.3],      // 载物台升到工作距离（调焦轮跟着转）
  power: [5.6, 6.5],     // 镜柱自上而下通电
  scan: [6.3, 7.5],      // 电子束扫过切片，屏幕上一行行出图
  reorg: [7.05, 8.0],    // 显微图像重新组织成下一页
  enter: [7.4, 9.0],     // 镜头转向屏幕，正对，推进去
};
export const beat = (name, o) => { const [a, b] = BEATS[name]; return clamp01((o * TOTAL - a) / (b - a)); };
export const at = (name, k = 0) => (BEATS[name][0] + (BEATS[name][1] - BEATS[name][0]) * k) / TOTAL;

// 页面还没载入时，进度停在这里等（扫描继续，不出载入动画）；页面一好就往下走
export const HOLD_AT = at('reorg');
// 从页面返回时，镜头先从屏幕里退到这里，再回到切片
export const LEAVE_TO = at('enter', 0.12);

// o → 每个机构的位置（都是 0…1，除了 tilt 是弧度）
export function pose(o) {
  o = clamp01(o);
  const clamp = beat('clamp', o), up = smooth(beat('raise', o));   // up：片夹立起来几成
  return {
    fly: glide(beat('fly', o)),
    carriage: smooth(beat('carriage', o)) * (1 - heavy(beat('retract', o))),   // 1 = 在栈桥尽头
    gate: smooth(beat('gate', o)) * (1 - smooth(beat('shut', o))),             // 1 = 全开
    clip: 1 - up * (1 - smooth(clamp01(clamp * 2))),                           // 西端的挡块：1 = 合上
    latch: 1 - up * (1 - smooth(clamp01(clamp * 2 - 0.8))),                    // 上沿的压条：1 = 压住
    tilt: (Math.PI / 2) * (1 - up * (1 - heavy(beat('tilt', o)))),             // 片夹：0 = 立着，π/2 = 平放
    lift: smooth(beat('lift', o)),
    power: beat('power', o),
    scan: beat('scan', o),
    reorg: smooth(beat('reorg', o)),
    enter: smooth(beat('enter', o)),
    inside: heavy(beat('retract', o)),                                         // 切片进了样品舱几成
  };
}

// 状态机。只有这几种状态，每个输入在每种状态下要么有明确的去向，要么被忽略（连点、乱按都不会让两段动画打架）。
//   idle     在切片上，什么都没开始
//   running  正在放
//   held     放到 HOLD_AT，等页面载入
//   page     镜头已经进屏，页面接管
//   leaving  从页面退出来
//   frozen   停在某一刻不动（Direct 里跳到这一段调镜头、调灯）
export function createSequencer({ seconds = TOTAL, leaveSeconds = 1.3 } = {}) {
  let state = 'idle', o = 0, slice = -1;
  const api = {
    get state() { return state; }, get o() { return o; }, get slice() { return slice; },
    set seconds(s) { if (s > 0) seconds = s; },
    // 开始：只有闲着的时候才行
    start(i) { if (state !== 'idle' || !(i >= 0)) return false; slice = i; o = 0; state = 'running'; return true; },
    // 跳过：页面好了就直接到底，没好就跳到等待的那一刻
    skip(pageReady = true) {
      if (state !== 'running' && state !== 'held' && state !== 'frozen') return false;
      if (pageReady) { o = 1; state = 'page'; } else { o = HOLD_AT; state = 'held'; }
      return true;
    },
    // 返回：从页面里退出来；途中取消则立刻回到切片
    back() {
      if (state === 'page') { state = 'leaving'; return true; }
      if (state === 'running' || state === 'held' || state === 'frozen') { api.reset(); return true; }
      return false;
    },
    reset() { state = 'idle'; o = 0; slice = -1; },
    // Direct：直接落到某一刻，停在那里
    seek(i, to) { slice = i; o = clamp01(to); state = 'frozen'; },
    resume() { if (state !== 'frozen') return false; state = o >= 1 ? 'page' : 'running'; return true; },
    // 每一帧。返回这一帧里发生的事：'arrived'（到了页面）、'left'（退完了，该回到切片了）或 null
    tick(dt, pageReady = true) {
      if (state === 'running' || state === 'held') {
        const limit = pageReady ? 1 : HOLD_AT;
        if (state === 'held' && !pageReady) return null;
        state = 'running';
        o = Math.min(limit, o + dt / seconds);
        if (o >= 1) { o = 1; state = 'page'; return 'arrived'; }
        if (o >= limit) state = 'held';
      } else if (state === 'leaving') {
        o = Math.max(LEAVE_TO, o - (dt / leaveSeconds) * (1 - LEAVE_TO));
        if (o <= LEAVE_TO) { api.reset(); return 'left'; }
      }
      return null;
    },
  };
  return api;
}
