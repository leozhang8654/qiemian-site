// 负责人在 Direct mode 里调的东西。默认值在这里；public/tune.json 只存改过的部分，
// 打开页面时合并在默认值之上。tune.json 随网站一起发布。
//   values  滑块、开关、颜色（键见 TUNE_DEFAULTS，面板的分组见 direct/schema.js）
//   cams    自定义镜头关键帧：[[剧情时间, [x,y,z], [目标x,y,z]], ...]，同一时刻会替换内置的关键帧
//   layout  Move 工具：选择器 → { x, y（vw/vh 偏移）, s（缩放）, hidden }
//   text    Text 工具：选择器 → { text, size, font, weight, italic }
export const TUNE_DEFAULTS = {
  exposure: 1, fov: 42,
  bloom: 0.8, bloomThreshold: 1.05, crtScan: 0.06, crtNoise: 0.014, crtVignette: 1,
  fogNear: 1, fogFar: 1,
  hemi: 0.35, key: 0.55, lamp: 3, crt: 5, figureEnv: 0.12, metalEnv: 0.22,
  cityEnd: 0.5, // 城市拆解停在哪里：0 完全实体，1 拆到只剩线框
  cityDim: 0.15, cityBright: 1, virtRate: 0.08, virtP: 0.5,
  gridColor: '#33ff66', gridBright: 1,
  glassColor: '#56625c', glassOpacity: 0.03,
  showCode: false, // 代码雨和楼面代码字符
};

export const tune = { values: { ...TUNE_DEFAULTS }, cams: [], layout: {}, text: {} };

export const tuneReady = fetch(import.meta.env.BASE_URL + 'tune.json', { cache: 'no-store' })
  .then((r) => (r.ok ? r.json() : {}))
  .catch(() => ({}))
  .then((saved) => {
    Object.assign(tune.values, saved.values);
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
