# 切面：Leo 的个人网站 — 给 Claude 的工作笔记

个人网站主页“切面”：一个复古科幻房间按游戏渲染层倒着崩解，玻璃落下把沉思的少年竖切成片，切面就是网站目录。整页就是这个滚动驱动的 Three.js 场景，没有别的内容。

来历：最早是 Claude artifact“切面主页设计方案”（https://claude.ai/artifact/XKN1TobHPVXE5KuQ9h6ZD3，v0.2），那是设计方案文档加原型。2026-12-12 搬到这里，负责人要求网站独立出来：设计文档（分镜、崩解层级、变体、七个切面说明、实现评估、提示词）**不放进网站**，留在 artifact 里。不要把这些内容加回来。artifact 不会和这里同步。

## Direct mode：负责人怎么指挥设计

负责人做设计，Claude 来实现。这里的 Direct mode 是从音乐网站（`~/Documents/ChatGPT/网站/replay-2026-gallery`）移植来的，同样的面板（Tweakpane）、同样的工具和文件，负责人要的就是“和音乐网站一样的操作空间”。原型自带的旧面板负责人说不好，已经换掉。

```bash
npm run direct     # 开发服务器，打开 /?direct
```

开发服务器里左下角有一个 **DIRECT** 按钮，点它打开或收起面板（负责人要求加的）；网址带 `?direct` 时自动打开。

- **N** 备注：点任何地方写一条，Enter 保存。存进 `direction/notes.json`，截图在 `direction/shots/NNN.jpg`（只截 3D 画面，红圈是点的位置）。同时记下阶段 `stage`、滚动进度 `scrollT`、剧情时间 `story`、页面位置 `scrollY`、镜头 `camera`、点中的切片 `target`。
- **C** 自由镜头：拖动旋转，右键拖动平移，滚轮缩放。“这一刻的镜头”里“用自由镜头的取景作为这一刻的镜头”把取景存成 `tune.cams` 里当前剧情时间的关键帧（`[剧情时间, 位置, 目标点]`，相差 0.006 以内算同一时刻，会替换内置关键帧）；`proto.js` 在关键帧之间插值。
- **M** 移动：拖动文字或按钮，`[` `]` 缩放，方向键微调，Delete 隐藏，0 复位。存进 `tune.layout`。能移动的块在 `src/direct/move.js` 的 `BLOCKS`，新加页面元素时把它加进去。
- **T** 文字：点文字改写（`*词*` 斜体，换行就是换行），调字号、字体、粗细、斜体，拖动移动。存进 `tune.text`。负责人定稿的改写要并回 `index.html`，再删掉那条。程序填进去的文字（切片名字、切片说明）只能改样式。
- 滑块、开关、颜色按 `src/direct/schema.js` 生成，默认值在 `src/tune.js` 的 `TUNE_DEFAULTS`。“这一组恢复默认”可以 ⌘Z 撤回。
- 面板开着时，页面右上角出现阶段按钮（完整、贴图……目录），点了直接滚到那个阶段。
- **H** 收起面板，**Esc** 退出当前工具，**⌘Z** 撤销移动、改写和复位。

存储：`tools/direct-server.js` 是 Vite 中间件（`/__direct`，`apply: 'serve'`），写 `public/tune.json`、`direction/notes.json` 和截图。`public/tune.json` 只存和默认值不同的部分，随网站发布；`src/tune.js` 把它合并到默认值上，`src/layout.js` 在正式页面里应用 `layout` 和 `text`。

面板代码不进 `npm run build`：入口在 `src/main.js` 的 `directButton()` / `openDirect()`，只在 `import.meta.env.DEV` 时运行，按钮的样式也写在那里（不进 `style.css`）。构建后 `grep -rlE "tweakpane|__direct|direct-open" dist` 必须什么都找不到。

加一个新滑块：在 `src/tune.js` 的 `TUNE_DEFAULTS` 加默认值，在 `src/proto.js` 里用 `TN.<键>`（需要即时生效的写进 `retune()`），在 `src/direct/schema.js` 加一行。

### 负责人说“做我的备注”/“看看我的备注”

1. 读 `direction/notes.json`，从最早的 `"status": "open"` 开始。
2. 看每条的 `shot` 截图。要看实时画面，在浏览器面板打开 `http://127.0.0.1:<端口>/?direct&note=<id>`，会跳到那条备注的位置（自由镜头写的备注会回到那个镜头）。
3. 动手改。意思不明确就问，不要猜。`public/tune.json` 里负责人调过的值是有意的。
4. 改完就从 `notes.json` 删掉那条，并删掉它的截图；在对话里说明改了什么。需要负责人回答时留着它，设 `"status": "question"` 和简短的 `"reply"`（面板显示在备注下面）。标成 `"done"` 的备注，面板下次读取时服务器会自动清掉。
5. 在浏览器面板里检查结果再汇报。

代码在 GitHub 私有仓库 https://github.com/leozhang8654/qiemian-site（`main`）。还没有发布成网站。

## 文件

- `index.html`：只有场景的骨架（舞台、右上角按钮、进度条、切片说明面板）。`src/style.css`：页面样式。
- `src/main.js`：滚动驱动（滚动位置就是时间轴）、阶段、切片说明、Direct 入口。
- `src/proto.js`：3D 场景主体（房间崩解着色器、少年与椅子、玻璃切片、镜头、后期）。对外的 `P` 有 `setT`、`retune`、`view`、`getView`、`capture`、`pick`、`camera`、`storyT`。
- `src/city.js`、`src/citygeo.js`、`src/citymat.js`：崩解后出现的城市。
- `src/sections.js`：七个切面（`SECTIONS`）和它们的程序画法。
- `public/models/fig.gltf.json`：少年（Microsoft Rocketbox，MIT）和椅子；`anat.gltf.json`：“光之体”的解剖截面（Z-Anatomy / BodyParts3D，CC BY-SA 4.0，上线时要在页面上署名）。glTF JSON 内嵌二进制，`loadModel()` 在浏览器里还原成 GLB。
- `public/img/poster.jpg`：3D 还没加载出来时的海报。
- `docs/`：负责人早先的想法整理和主题方向建议。

## 文案

页面是中文。语气：神秘、克制、带一点妖艳。
