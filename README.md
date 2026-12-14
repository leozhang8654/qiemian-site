# 切面 · QIEMIAN

一段由滚动驱动的实时三维短片。镜头穿过玻璃，沿着高架线后退，直到开场的房间只剩塔顶的一点暖光。扫描过后，白绿色的楼层线和建筑转角逐段收拢，重组成房间里沉思的人和座椅。玻璃依次落下，切开的八片剖面可逐片查看。

![夜间主街与塔顶房间](public/img/still-city.jpg)

[打开已发布的网站](https://leozhang8654.github.io/qiemian-site/) · [城市主镜头](https://leozhang8654.github.io/qiemian-site/?t=0.325) · [查看扫描中的街区](https://leozhang8654.github.io/qiemian-site/?t=0.51) · [八片剖面](https://leozhang8654.github.io/qiemian-site/?t=1)

## 本地运行

使用 Node.js 22，运行 `npm ci` 和 `npm run dev`。使用 `npm run direct` 打开本地编辑面板，使用 `node --test` 运行测试，使用 `npm run build` 构建静态网站。可通过 `npm run preview` 预览构建结果。

滚动可控制播放与倒放，数字键 1–5 跳至对应章节。从玻璃落下到八片展开约需滚动 2.17 屏。结尾可点选切片或编号，按 Esc 放回。系统设置减弱动态效果或使用 `?motion=reduce` 时关闭镜头阻尼和环境动画。

| 剧情时间 | 画面 |
| --- | --- |
| `?t=0.16` | 出窗与近景幕墙 |
| `?t=0.232` | 掠过屋顶 |
| `?t=0.325` | 夜间全景 |
| `?t=0.51` | 扫描越过高架线，左后方两片街区进入线框 |
| `?t=0.625` | 线框都市 |
| `?t=0.72` | 楼体与座椅的重组 |
| `?t=0.845` | 重构后的人偶 |
| `?t=1` | 八片剖面，每片夹在两块玻璃之间 |

## 城市与扫描

主街从前景弯向塔下广场，左右两组办公楼之间留出通往主塔的视线。扫描时，左后方两片街区的建筑沿环路和放射大道排列，弯道旁的地块进一步拆小，为道路留出空间。新增建筑与原有楼群共用扫描和重构机制。

| 默认画质 | 建筑 | 参与重构的轮廓线段 | 窗格采样点 |
| --- | ---: | ---: | ---: |
| 高 | 5,168 | 130,782 | 245,242 |
| 低 | 3,185 | 91,439 | 67,771 |

![扫描后的城市轮廓](public/img/still-scan.jpg)

## 实现

- `src/stage/districts.js` 组织主街视廊、低层街区与塔楼组团。主镜头位于 205 米高处，垂直视角 25°，扫描后升高。
- `src/stage/architecture.js` 的退台主塔、内收的玻璃顶层、双翼楼与空中连桥沿用楼层和窗格采样。`streets.js` 使双线高架、车流与路面反光共用一条中线。
- `src/stage/atmosphere.js` 将云隙、远城和两层高度雾叠入夜景。扫描后，夜景渐隐，真实建筑的轮廓继续重组。
- `src/stage/city-lod.js` 沿摄影轨迹估算建筑在画面中的尺寸，把精细几何优先分配给近景。远处保留天际线和立面明暗。
- `src/stage/contours.js` 计算坐姿网格与水平面的交线，每条城市边对应一段剖线。建筑和窗格共用离场轨迹。
- `src/stage/figure.js` 在房间、重构和切片场景共用同一份人偶和椅子网格。切口使用由模型生成的掩膜，触控与鼠标均能选片。
- `src/stage/anatomy.js` 生成切口里面的虚拟解剖。人体图谱按人偶的骨架装进外壳、摆成同一个坐姿（`tools/blender/build_anatomy.py`），打开页面时在显卡上烘出每一刀的真实截面：骨、肌肉、脑、心肺和内脏各有自己的纹理，相邻两刀连续。

## 发布

GitHub Pages 从 `main` 的 `docs/` 目录发布。运行测试并构建后，将 `dist/` 中的发布文件同步到 `docs/`，保留 `.nojekyll`。本地编辑记录、工作笔记和试拍图不随网站发布。

## 素材

人物使用 MakeHuman CC0 基础网格，详见 [素材署名](assets-src/CREDITS.md)。切口里面的人体 `public/models/anatomy.bin` 是 [Z-Anatomy](https://github.com/Z-Anatomy/Models-of-human-anatomy)（基于 BodyParts3D）的衍生作品，以 CC BY-SA 4.0 发布，署名见 [anatomy.LICENSE.txt](public/models/anatomy.LICENSE.txt)；这个许可只适用于该模型文件。渲染使用 [Three.js](public/third-party/three-LICENSE.txt)。
