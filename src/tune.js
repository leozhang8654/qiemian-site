// 负责人在 Direct mode 里调的东西。默认值在这里；public/tune.json 只存改过的部分，
// 打开页面时合并在默认值之上。tune.json 随网站一起发布。
//   values  滑块、开关、颜色（键见 TUNE_DEFAULTS，面板的分组见 direct/schema.js）
//   cams    自定义镜头关键帧：[[剧情时间, [x,y,z], [目标x,y,z], 视野角], ...]，同一时刻会替换内置的关键帧
//   layout  Move 工具：选择器 → { x, y（vw/vh 偏移）, s（缩放）, hidden }
//   text    Text 工具：选择器 → { text, size, font, weight, italic }
export const TUNE_DEFAULTS = {
  // 画面
  exposure: 1, fov: 1, bloom: 1, grain: 0.02, vignette: 0.55, tint: 1, ca: 1, parallax: 1,
  // 房间
  lampKey: 1, lampCove: 1, roomSky: 1, roomRim: 1, roomNiche: 1,
  // 房间里的人偶（材质；体型和脸在 Blender 脚本里，见 README「制作流程」）
  figColor: '#d9d8d5', figRough: 0.3, figCoat: 0.8, figCoatRough: 0.05, jointColor: '#2d2f32', jointRough: 0.52, figEnv: 1.5, figAO: 1,
  // 城市
  cityBright: 1, winBright: 1, streetBright: 1, fog: 1,
  // 城市的规划（打开页面时生成一次，改完要刷新）
  cityHmax: 236, cityDome: 1, cityPark: 0.07,
  // 巨人（城市重组成的那个人）
  giantKey: 1, giantGroove: 1, giantLit: 1, giantRim: 1, giantAO: 1,
  // 玻璃：一块块落下切开他
  glassPace: 4, glassOverlap: 1.12, glassGravity: 2, glassDrop: 1, glassDip: 1, glassOrder: 0,
  glassThick: 1, glassHeight: 1, glassEdge: 1, glassHot: 1, glassRefl: 1, glassTint: 1, glassLine: 1,
  shockSize: 1, shockBright: 1, shake: 1,
  // 点云和切片
  pointSize: 1, sliceGap: 1.6, sliceShear: 1.5,
};

export const tune = { values: { ...TUNE_DEFAULTS }, cams: [], layout: {}, text: {} };

export const tuneReady = fetch(import.meta.env.BASE_URL + 'tune.json', { cache: 'no-store' })
  .then((r) => (r.ok ? r.json() : {}))
  .catch(() => ({}))
  .then((saved) => {
    // 只认现在还有的键：旧版本存下的值（比如旧城市的拆解参数）不再起作用，面板下次保存时会从文件里清掉
    for (const [k, v] of Object.entries(saved.values || {})) if (k in TUNE_DEFAULTS) tune.values[k] = v;
    tune.cams = saved.cams || [];
    tune.layout = saved.layout || {};
    tune.text = saved.text || {};
    return tune;
  });

// 存盘用：只留和默认值不同的值
export function tuneToSave() {
  const values = {};
  for (const [k, v] of Object.entries(tune.values)) if (v !== TUNE_DEFAULTS[k]) values[k] = v;
  return { values, cams: tune.cams, layout: tune.layout, text: tune.text };
}
