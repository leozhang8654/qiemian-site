import { SLICE_PACE } from './stage/timeline.js';

// Direct mode 里调的东西。默认值在这里；public/tune.json 只存改过的部分，
// 打开页面时合并在默认值之上。tune.json 随网站一起发布。
//   values  滑块、开关、颜色（键见 TUNE_DEFAULTS，面板的分组见 direct/schema.js）
//   cams    自定义镜头关键帧：[[剧情时间, [x,y,z], [目标x,y,z], 视野角], ...]，同一时刻会替换内置的关键帧
//   layout  Move 工具：选择器 → { x, y（vw/vh 偏移）, s（缩放）, hidden }
//   text    Text 工具：选择器 → { text, size, font, weight, italic }
//   copy    程序填进去的文字（章节名、章节说明、切片编号、索引条目）的改写：键 → 文字，键见各元素的 data-copy
export const TUNE_DEFAULTS = {
  // 画面
  exposure: 1, fov: 1, bloom: 1, grain: 0.02, vignette: 0.55, tint: 1, ca: 1, parallax: 1,
  // 房间
  lampKey: 1, lampCove: 1, roomSky: 1, roomRim: 1, roomNiche: 1, tableColor: '#b4a48d', rugColor: '#211f1d', towerGlow: .23,
  // 房间里的人偶（材质；体型和脸在 Blender 脚本里，见 README「制作流程」）
  figColor: '#d9e0e2', figRough: 0.38, figCoat: 0.51, figCoatRough: 0.16, jointColor: '#2d2f32', jointRough: 0.52, figEnv: 1.5, figAO: 1.16, chairColor: '#462126',
  // 城市
  cityBright: 1, winBright: 1, winAA: 1, groundPush: 1, streetBright: 1, fog: 1, skyDepth: 1, interior: 1, reflections: 1, facadeTrim: 1,
  // 转化：扫描波之后，白绿色的线和点
  scanBright: 1, clayBright: 1, blueprint: 1, lineHold: 1, storeys: 1, flightLight: 1, drawLength: 1, planBright: 1,
  // 城市的规划（打开页面时生成一次，改完要刷新）
  cityHmax: 290, nearDetail: 1, cityDome: 1, cityPark: 0.07, cityArchitecture: 1, cityRoof: 1, traffic: 1, roadMark: 1,
  // 巨人（城市重组成的那个人）
  giantKey: 1, giantGroove: 1, giantLit: 0, giantRim: 1, giantAO: 1, cutBack: 1,
  // 玻璃：一块块落下切开他
  glassPace: SLICE_PACE.glass, glassOverlap: 1.12, glassGravity: 2, glassDrop: 1, glassDip: 1, glassOrder: 0,
  glassThick: 1, glassHeight: 1, glassEdge: 1, glassHot: 1, glassRefl: 1, glassTint: 1, glassLine: 1,
  shockSize: 1, shockBright: 0.53, shake: 0.8,
  // 点云和切片
  pointSize: 1, pointEnergy: .08, pointLift: 1, pointBend: 1, exitPace: 1.93, morphEase: .75, morphPace: 1.65,
  sliceGap: 2.75, sliceShear: 1.22, sliceGlass: 1, dropFirst: true, inactiveDim: 0.18, cutLight: 1, spreadPace: SLICE_PACE.spread,
  // 滚动的惯性；放回切片用多久；没选时切片逐片亮起的幅度和间隔
  signSize: 1, signSpeed: 1, signBright: 1,   // 「往下滚」的大标识
  scrollLag: .2, returnTime: 1.1, invite: .13, inviteEvery: 5,
  // 切口里面：虚拟解剖（anatomy.js）。前四个即时生效，其余的烘在切口贴图里，改了自动重烘
  anatRelief: 2.4, anatSheen: 1, anatAmb: 0.26, anatEdge: 1,
  anatFiber: 1, anatCells: 1, anatIso: 1, anatJade: 0.55, anatFat: 1, anatBone: 1, anatVar: 0.18, anatWall: 1, anatGut: 1,
  // 观察（THE OBSERVER）：选中的切片被送到显微镜下，屏幕上出现下一页
  obsScroll: 5.2, obsFade: .11, obsReturn: 1.2, obsExposure: 1.16, obsKey: 1, obsAmb: 1, obsEnv: 1, obsLamp: 1, obsLine: 1, obsShadow: 1, obsAO: 1, obsSeam: 1, obsLit: 0, obsRim: 1, obsHaze: 1, obsPlan: 1,
  obsWear: 1, obsCopper: 1, obsSplay: 1, obsFocus: 1, obsProbe: 1, obsBeam: 1,
  screenZoom: 1, screenCells: 1, screenData: 1, screenRim: 1, screenDepth: .62,
  screenBright: 1, screenGlass: 1, screenStandby: 1, screenMarks: 1,
};

export const tune = { values: { ...TUNE_DEFAULTS }, cams: [], layout: {}, text: {}, copy: {} };

export const tuneReady = fetch(import.meta.env.BASE_URL + 'tune.json', { cache: 'no-store' })
  .then((r) => (r.ok ? r.json() : {}))
  .catch(() => ({}))
  .then((saved) => {
    // 只认现在还有的键：旧版本存下的值（比如旧城市的拆解参数）不再起作用，面板下次保存时会从文件里清掉
    for (const [k, v] of Object.entries(saved.values || {})) if (k in TUNE_DEFAULTS) tune.values[k] = v;
    tune.cams = saved.cams || [];
    tune.layout = saved.layout || {};
    tune.text = saved.text || {};
    tune.copy = saved.copy || {};
    return tune;
  });

// 存盘用：只留和默认值不同的值
export function tuneToSave() {
  const values = {};
  for (const [k, v] of Object.entries(tune.values)) if (v !== TUNE_DEFAULTS[k]) values[k] = v;
  return { values, cams: tune.cams, layout: tune.layout, text: tune.text, copy: tune.copy };
}
