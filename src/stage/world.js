// 《切面》的场景总控：一个房间、一座城市、同一个人。
// 房间里的人 → 镜头退出玻璃，看见整座夜里的城市 → 扫描波从房间向外，把城市一层层还原成数据
// → 线框收拢，重组成同一个坐着的人 → 切开。
// 对外的 P：setT、retune、view、getView、capture、pick、camera、storyT（Direct mode 用的就是这些）。
import * as THREE from 'three';
import { buildCity, HOME } from './city.js';
import { cityTrack } from './city-lod.js';
import { rng } from './citygeo.js';
import { loadFigure, makeRoomFigure, makeGiant } from './figure.js';
import { loadAnatomy } from './anatomy.js';
import { bindContours } from './contours.js';
import { buildPoints } from './points.js';
import { buildRoom } from './room.js';
import { makePost } from './post.js';
import { SEG, CUT, chapterAt, clamp01, lerp, sstep, within, setPace, follow } from './timeline.js';
import { loadObserver, makeObserver, observationShots } from './observer.js';
import { observationPath } from '../observer/camera.js';
import { TOTAL as OBS_BEATS } from '../observer/sequence.js';

const FIG_RY = Math.PI / 2;                       // 人朝东坐。镜头从头到尾都在他的左前方（东北）
const FIG_POS = new THREE.Vector3(-4.4, 0, -1.2); // 人在房间里的位置（房间局部坐标）：靠着西面的玻璃，城市在他身后脚下
const K = 480;                                    // 重组出来的人放大多少倍（坐高约 600 米）
const SLICES = 9;
// 显微镜（THE OBSERVER）立在巨人的东面：切片被抽出来时本来就是往东滑的，顺着走下去就到了
const OBS_AT = new THREE.Vector3(HOME.x + 4600, 0, HOME.z + 370);

export async function createWorld(host, { quality, tune = {}, defaults = {}, reduce = false, onState = () => {}, onProgress = () => {}, onSlices = () => {}, onSelect = () => {}, onLost = () => {}, onPace = () => {}, onObserver = () => {} } = {}) {
  const TN = { ...defaults, ...tune, cams: [...(tune.cams || [])] };
  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', alpha: false });
  if (!renderer.capabilities.isWebGL2) throw new Error('webgl2');
  let PR = Math.min(devicePixelRatio || 1, quality.dprMax); renderer.setPixelRatio(PR);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap; renderer.shadowMap.autoUpdate = false;
  renderer.info.autoReset = false;
  host.prepend(renderer.domElement); renderer.domElement.setAttribute('aria-hidden', 'true');
  const scene = new THREE.Scene(); scene.background = new THREE.Color('#010203');
  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 16000); camera.layers.enable(1);   // 第 1 层：显微镜上不投影的东西（玻璃、地面的光、电子束）

  // ---------- 城市和人物一起准备 ----------
  const R = rng(77);
  // 城市的规划参数在打开时用一次（Direct 的「城市的规划」，改完要刷新页面）
  const city = buildCity({ low: quality.low, msaa: quality.samples > 0, pixelRatio: PR, pointBudget: quality.points, onProgress: (p) => onProgress(0.72 * p, '生成城市'),
    gen: { nearDetail: TN.nearDetail, cams: TN.cams, hmax: TN.cityHmax, dome: TN.cityDome, park: TN.cityPark, architecture: TN.cityArchitecture, roof: TN.cityRoof, traffic: TN.traffic, roadMark: TN.roadMark } });
  scene.add(city.group);
  // 切口里面的人体：读不到也不影响前面的一切，切口退回原来的建筑剖面
  const anatP = loadAnatomy(import.meta.env.BASE_URL + 'models/anatomy.bin').catch((e) => { console.warn('anatomy', e); return null; });
  const [fig, anat] = await Promise.all([loadFigure(import.meta.env.BASE_URL + 'models/figure.glb'), anatP, city.ready]);
  onProgress(0.8, '安放人物');
  const roomFig = makeRoomFigure(fig);
  const room = buildRoom({ figure: roomFig.mesh, figPos: FIG_POS, figRot: FIG_RY, mirror: !quality.low });
  scene.add(room.group);
  const shared = { uReveal: { value: 1e9 }, uTime: city.uniforms.uTime, uOp: { value: 1 }, uCap: { value: 0 }, uKey: { value: new THREE.Vector3(0.52, 0.62, 0.58).normalize().applyAxisAngle(new THREE.Vector3(0, 1, 0), FIG_RY) } }; // 主光从他的左前上方来（镜头这一侧）
  const giant = makeGiant(fig, renderer, { slices: SLICES, K, shared, anat, S: quality.low ? 1024 : 2048 });
  giant.group.position.set(HOME.x, 0, HOME.z); giant.group.rotation.y = FIG_RY; giant.group.visible = false; scene.add(giant.group);
  await new Promise((r) => setTimeout(r, 0)); onProgress(0.88, '配对城市轮廓');
  const heightAt = bindContours(city, fig, K, FIG_RY, HOME);
  const pts = buildPoints({ city, fig, K, ry: FIG_RY, origin: { x: HOME.x, z: HOME.z }, pixelRatio: PR, rnd: R });
  pts.points.visible = false; scene.add(pts.points);

  // 房间里的反射：在房间的位置把城市拍成一张环境贴图
  { const cubeRT = new THREE.WebGLCubeRenderTarget(quality.low ? 256 : 512, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
    const cube = new THREE.CubeCamera(3, 12000, cubeRT); cube.position.set(HOME.x, HOME.floorY + 1.5, HOME.z);
    room.group.visible = false; cube.update(renderer, scene); room.group.visible = true;
    const pm = new THREE.PMREMGenerator(renderer); const env = pm.fromCubemap(cubeRT.texture).texture;
    city.uniforms.uCityEnv.value = cubeRT.texture;
    city.uniforms.uProbe.value = 1;
    room.setEnv(env);
    // 人偶自己的反射：在他胸口的位置，把亮着灯的房间连同窗外的城市再拍一张。
    // 亮面的壳靠这张图才有连贯的反射（头顶的灯罩、天花的灯带、壁龛、窗框）；只靠点光源的话高光是一个针尖，看上去就是塑料。
    const figRT = new THREE.WebGLCubeRenderTarget(256, { type: THREE.HalfFloatType });
    const figCube = new THREE.CubeCamera(0.15, 12000, figRT); figCube.position.set(HOME.x + FIG_POS.x + 0.38, HOME.floorY + 0.95, HOME.z + FIG_POS.z - 0.06);
    room.setLevel(1, 100, TN); roomFig.mesh.visible = false; scene.updateMatrixWorld(true);   // 距离给 100：这时地面的镜面反射和远看的光晕都关着
    figCube.update(renderer, scene); roomFig.mesh.visible = true;
    const figEnv = pm.fromCubemap(figRT.texture).texture; pm.dispose(); figRT.dispose();
    Object.values(roomFig.mats).forEach((m) => { m.envMap = figEnv; }); }   // 强度在 retune() 里（Direct：人偶 · 反射）

  const post = makePost(renderer, scene, camera, { samples: quality.samples, bloom: true });

  // ---------- 镜头 ----------
  const RL = (x, y, z) => [HOME.x + x, HOME.floorY + y, HOME.z + z];                       // 房间局部 → 世界
  const cs = Math.cos(FIG_RY), sn = Math.sin(FIG_RY);
  const GL = (x, y, z) => [HOME.x + x * cs + z * sn, y, HOME.z - x * sn + z * cs];          // 巨人局部（米，已放大）→ 世界
  const FT = [FIG_POS.x + 0.38, 0.9, FIG_POS.z - 0.06]; // 人的身体中心（头前倾，所以在椅子前面，也就是偏东）
  // [剧情时间, 位置, 看向, 视野角]
  // 一条连续的后退：从人的面前（他的左前方）退出东面的玻璃，离开塔顶，掠过楼群，沿主街退出核心区。
  // 停下来的那个画面是城市的主镜头：视线穿过两侧街区抵达塔顶，扫描时再抬高机位。
  const keys0 = [
    // 开场：镜头在人的左前方、略高，略微俯视。人在画面右侧三分之一，身后是玻璃转角和脚下铺开的城市；面前留空放题目
    [0.0, RL(-1.92, 1.43, -3.63), RL(FT[0] + 0.18, 0.73, FT[2] + 0.22), 30],  // 整个人连同脚和落在地毯上的影子都在画面里，四周再留一点房间
    [0.1, RL(0.3, 1.5, -4.25), RL(FT[0] + 0.5, 0.76, FT[2] + 0.36), 34],
    [0.128, RL(0.65, 1.55, -5.3), RL(FT[0] + 0.8, 0.8, FT[2] + 0.46), 34],          // 穿过北面的玻璃（两根竖框之间）
    ...cityTrack(TN.cityHmax),
    [0.44, [1750, 860, -1000], [-110, 90, 40], 36],                               // 波出发以后再升高一点，看得见一圈圈的状态
    [0.52, [1800, 1160, -900], [-20, 20, -40], 38],
    [SEG.scan[1], [1450, 758, -878], [0, 166, -60], 35],
    [SEG.data[1], [1390, 692, -857], [0, 175, -20], 35],
    [0.76, GL(840, 542, 1530), GL(0, 248, 60), 34],
    [SEG.morph[1], GL(830, 326, 1240), GL(0, 300, 62), 30],
    [SEG.figure[1], GL(910, 285, 1160), GL(0, 296, 65), 30],
    // 玻璃落下时镜头几乎不动，只微微后退、抬高，让上方留出玻璃砸下来的空间；拉开以后才转到侧面
    [SEG.slice[0] + CUT * (SEG.slice[1] - SEG.slice[0]), GL(860, 345, 1330), GL(0, 318, 68), 32],
    [0.942, GL(830, 418, 1490), GL(-24, 300, 65), 32],
    // 退远，同时收窄视角。压低各片之间的透视差，避免外侧切片遮住相邻切口。
    [.951, GL(752, 499, 2190), GL(-32, 296, 57), 24],
    [SEG.slice[1], GL(660, 578, 3040), GL(-34, 294, 48), 19.1],
    [1.0, GL(632, 548, 3210), GL(-36, 294, 45), 18.3],
  ];
  // 两条镜头轨：keys 是主时间轴（剧情时间 0…1）；okeys 是切片被送去观察的那一段（进度 0…1，在 Direct 里记作剧情时间 1…2）
  let keys = [], okeys = [], obsFrom = null, cameraAt = null;
  function buildTrack(base, cams) {
    const ks = base.map((k) => ({ t: k[0], v: [...k[1], ...k[2], k[3]] }));
    for (const [u, cp, ct, fv] of cams) {   // Direct 里存下的镜头：[剧情时间, 位置, 看向, 视野角（可省）]
      const i = ks.findIndex((k) => Math.abs(k.t - u) < 0.006);
      if (i >= 0) ks[i] = { t: ks[i].t, v: [...cp, ...ct, fv ?? ks[i].v[6]], custom: true };
      else { ks.push({ t: u, v: [...cp, ...ct, fv ?? camAtRaw(u, ks)[6]], custom: true }); ks.sort((a, b) => a.t - b.t); }
    }
    // 每个分量的切线：保形（单调）三次插值，穿过关键帧时不停顿，也不会来回摆
    const n = ks.length;
    for (let i = 0; i < n; i++) {
      ks[i].m = ks[i].v.map((_, c) => {
        if (i === 0 || i === n - 1) return 0;
        const d0 = (ks[i].v[c] - ks[i - 1].v[c]) / (ks[i].t - ks[i - 1].t), d1 = (ks[i + 1].v[c] - ks[i].v[c]) / (ks[i + 1].t - ks[i].t);
        return d0 * d1 <= 0 ? 0 : (2 * d0 * d1) / (d0 + d1);
      });
    }
    return ks;
  }
  function rebuildKeys() {
    const cams = TN.cams || [];
    keys = buildTrack(keys0, cams.filter((c) => c[0] <= 1.0005));
    if (!observer) { okeys = []; cameraAt = null; return; }
    // 观察：从抽出切片时的镜头出发（没有的话用一个差不多的），经过几个机位，最后正对屏幕、页面恰好占满窗口
    const add = (p) => [p[0] + OBS_AT.x, p[1] + OBS_AT.y, p[2] + OBS_AT.z], end = observer.screen.endView();
    const from = obsFrom || [0, add([-4300, 330, -1900]), add([-3700, 300, -300]), 30];
    const base = [from, ...observationShots(camera.aspect, end).map(([b, cp, ct, fv]) => [b / OBS_BEATS, add(cp), add(ct), fv]), [1, add(end.pos.toArray()), add(end.look.toArray()), end.fov]];
    okeys = buildTrack(base, cams.filter((c) => c[0] > 1.0005 && c[0] < 1.9995).map((c) => [c[0] - 1, c[1], c[2], c[3]]));
    cameraAt = observationPath(okeys);
  }
  function camAtRaw(t, ks) {
    let i = 0; while (i < ks.length - 2 && t > ks[i + 1].t) i++;
    const a = ks[i], b = ks[i + 1], h = b.t - a.t, u = clamp01((t - a.t) / h), u2 = u * u, u3 = u2 * u;
    return a.v.map((p, c) => (2 * u3 - 3 * u2 + 1) * p + (u3 - 2 * u2 + u) * h * (a.m ? a.m[c] : 0) + (-2 * u3 + 3 * u2) * b.v[c] + (u3 - u2) * h * (b.m ? b.m[c] : 0));
  }

  // ---------- 可调参数（Direct mode 的滑块） ----------
  const C = (r, g, b) => new THREE.Color(r, g, b);
  // 夜空：近黑，地平线上一层很薄的青绿色余光。不要灰蒙蒙的（太亮、太灰），也不要蓝色
  const NIGHT = { glow: C(.021, .046, .046), hor: C(.006, .018, .025), fog: C(.005, .014, .017), zen: C(.0007, .002, .003) };
  const DATA = { glow: C(.006, .02, .017), hor: C(.006, .016, .014), fog: C(.003, .008, .007), zen: C(.0008, .003, .0028) };
  let observer = null;
  function retune(patch = {}) {
    Object.assign(TN, patch); if (patch.cams) TN.cams = patch.cams.map((c) => [c[0], [...c[1]], [...c[2]], ...(c[3] != null ? [c[3]] : [])]);
    post.grade.uniforms.uGrain.value = reduce ? TN.grain * 0.5 : TN.grain; post.grade.uniforms.uVig.value = TN.vignette; post.grade.uniforms.uTint.value = TN.tint;
    city.uniforms.uWin.value = 1.2 * TN.winBright; city.uniforms.uWinAA.value = TN.winAA; city.setGroundPush(TN.groundPush); city.uniforms.uStreet.value = TN.streetBright;
    city.uniforms.uInterior.value = TN.interior; city.uniforms.uDraw.value = TN.drawLength;
    city.uniforms.uTrim.value = TN.facadeTrim;
    city.uniforms.uStructure.value = TN.storeys; city.uniforms.uFlightLight.value = TN.flightLight;
    pts.uniforms.uSizeK.value = TN.pointSize;
    pts.uniforms.uLift.value = TN.pointLift; pts.uniforms.uBend.value = TN.pointBend; pts.uniforms.uEnergy.value = TN.pointEnergy * (quality.low ? 1.8 : 1);
    city.uniforms.uReflection.value = TN.reflections; city.uniforms.uFront.value = TN.scanBright;
    city.uniforms.uClay.value = TN.clayBright; city.uniforms.uPlan.value = TN.planBright; city.uniforms.uHold.value = TN.lineHold;
    post.grade.uniforms.uCA.value = 0.0003 * TN.ca;
    // 房间里的人偶
    const M = roomFig.mats;
    M.body.color.set(TN.figColor); M.body.roughness = TN.figRough; M.body.clearcoat = TN.figCoat; M.body.clearcoatRoughness = TN.figCoatRough;
    M.leather.color.set(TN.chairColor);
    M.joint.color.set(TN.jointColor); M.joint.roughness = TN.jointRough;
    Object.values(M).forEach((m) => { m.envMapIntensity = TN.figEnv; }); roomFig.u.uAOk.value = TN.figAO;
    room.retune(TN);
    // 巨人和玻璃
    giant.u.uCutK.value = TN.cutLight; giant.u.uKeyK.value = TN.giantKey; giant.u.uGrooveK.value = TN.giantGroove; giant.u.uLitK.value = TN.giantLit; giant.u.uRimK.value = TN.giantRim; giant.u.uAOg.value = TN.giantAO; giant.u.uBackK.value = TN.cutBack;
    // 切口里面：即时的四个，加上烘在贴图里的（变了才重烘，八刀一共几十毫秒）
    giant.anat.uRelief.value = TN.anatRelief; giant.anat.uSheen.value = TN.anatSheen; giant.anat.uAmb.value = TN.anatAmb; giant.anat.uEdgeK.value = TN.anatEdge;
    if (giant.bakeParams) {
      const bp = giant.bakeParams, want = { uFibK: TN.anatFiber, uCellK: TN.anatCells, uIsoK: TN.anatIso, uJadeK: TN.anatJade, uFatK: TN.anatFat, uBoneK: TN.anatBone, uVarK: TN.anatVar, uWallK: TN.anatWall, uGutK: TN.anatGut };
      let changed = false; for (const [k, v] of Object.entries(want)) if (bp[k].value !== v) { bp[k].value = v; changed = true; }
      if (changed) { giant.rebake(); ready = -1; }
    }
    giant.setDrop(TN.dropFirst ? 1 : 0); giant.setGlass(TN); hitT = giant.impacts().map((c) => SEG.slice[0] + c * CUT * (SEG.slice[1] - SEG.slice[0]));
    if (setPace(TN.glassPace, TN.morphPace, TN.spreadPace, TN.exitPace)) onPace();
    observer?.retune(TN);
    shadowDirty = true; rebuildKeys(); resize(); apply(T);
  }

  // ---------- 时间轴 ----------
  let scanNow = -1e5, camDist = 1e4, hitT = [];
  let expoBase = 1, O = 0, watch = -1, fovObs = 30;   // O：观察那一段的进度；watch：送去观察的是哪一片（−1 = 没有）
  let T = 0, override = null, focus = -1, hover = -1, time = reduce ? 31.4 : 0, dirty = true, last = performance.now();
  const camPos = new THREE.Vector3(), camTgt = new THREE.Vector3(), tgtNow = new THREE.Vector3(); let fovNow = 32, framing = 0;
  const depth = fig.boxAll.max.z - fig.boxAll.min.z;
  function apply(t) {
    dirty = true;
    // 扫描波：从房间出发，匀速向外
    const sp = within(SEG.scan, t), scan = t < SEG.scan[0] ? -1e5 : lerp(-40, city.scanEnd, Math.pow(sp, 1.12));
    scanNow = scan;
    const u = city.uniforms, dk = sstep(0.05, 0.9, sp);
    u.uSkyGlow.value.lerpColors(NIGHT.glow, DATA.glow, dk); u.uSkyHor.value.lerpColors(NIGHT.hor, DATA.hor, dk);
    u.uFogC.value.lerpColors(NIGHT.fog, DATA.fog, dk); u.uSkyZen.value.lerpColors(NIGHT.zen, DATA.zen, dk);
    for (const c of [u.uSkyGlow, u.uSkyHor, u.uSkyZen]) c.value.multiplyScalar(TN.skyDepth);
    u.uFogD.value = lerp(0.00049, 0.00022, dk) * TN.fog; u.uDome.value = 1 - dk;
    // 椅面、骨盆、前臂附近密集的截面可以快一些，给肩颈和头部留出完整的一拍。
    const phase = within(SEG.morph, t);
    const mp = phase + TN.morphEase*phase*phase*(1-phase);
    u.uVis.value = TN.cityBright * (1 - 0.45 * sstep(0.2, 1, mp));
    u.uLine.value = TN.blueprint * (1 - sstep(SEG.morph[1], SEG.figure[0] + .019, t));
    u.uMorph.value = mp;
    city.update(time, scan);
    u.uPool.value = sstep(0.5, 1, mp);
    // 房间：波一出发，灯就灭了
    const roomK = 1 - sstep(SEG.scan[0], SEG.scan[0] + 0.012, t);
    room.group.visible = t < SEG.scan[0] + 0.014;
    // 线框落到剖线，窗格沿相同的路径落到实体表面。
    pts.uniforms.uAlpha.value = 1 - sstep(SEG.morph[1] - 0.004, SEG.figure[0] + 0.023, t);
    pts.points.visible = TN.pointEnergy > 0 && scan > 2.25 * u.uBand.value && pts.uniforms.uAlpha.value > 0;
    giant.group.visible = mp > .35;
    shared.uReveal.value = mp >= 1 ? 1e9 : heightAt(mp);
    // 切开
    // 先是玻璃一道道落下（cut），落完才拉开（after）；拉开时每一片带着夹住它的两块玻璃，切口亮起来
    const cp = within(SEG.slice, t), cut = clamp01(cp / CUT), after = clamp01((cp - CUT) / (1 - CUT)), sep = sstep(0, 1, after);
    giant.layout(sep * TN.sliceGap, sep * TN.sliceShear, cut, sstep(0, 0.45, after), lerp(1, Math.min(1, TN.sliceGlass), sstep(0.04, 0.4, after)));
    // 画面
    const inCity = sstep(SEG.exit[0], SEG.exit[1], t), inData = sstep(SEG.scan[0], SEG.scan[1], t);
    expoBase = TN.exposure * lerp(lerp(1.0, 1.55, inCity), 1.05, inData); renderer.toneMappingExposure = expoBase;
    if (t > 0.8) needObserver();
    // 泛光只留给真正亮的东西：塔冠、少数热窗、车流。不用它给整座城市蒙一层光
    post.bloom.strength = TN.bloom * lerp(lerp(0.3, 0.28, inCity), 0.5, inData);
    post.bloom.threshold = lerp(lerp(1.0, 0.84, inCity), 0.78, inData);
    const c = override || camAtRaw(t, keys);
    camPos.set(c[0], c[1], c[2]); camTgt.set(c[3], c[4], c[5]); fovNow = c[6] ?? fovNow;
    room.setLevel(roomK, camPos.distanceTo(room.group.position), TN);
    onState({ t, chapter: chapterAt(t) });
  }

  let VW = 1, VH = 1;
  function resize() {
    const w = host.clientWidth || 1, h = host.clientHeight || 1; VW = w; VH = h; dirty = true;
    renderer.setSize(w, h, false); post.setSize(w, h); camera.aspect = w / h;
    if (observer) { observer.screen.setAspect(w / h); rebuildKeys(); }
  }
  const ro = new ResizeObserver(resize); ro.observe(host);

  // ---------- 每一帧 ----------
  const mouse = new THREE.Vector2(9, 9), par = new THREE.Vector2(), ray = new THREE.Raycaster(), v3 = new THREE.Vector3(), v3b = new THREE.Vector3();
  const worldX = new THREE.Vector3(cs, 0, -sn), worldZ = new THREE.Vector3(sn, 0, cs);
  let onScreen = true; new IntersectionObserver((e) => { onScreen = e[0].isIntersecting; }).observe(host);
  let slow = 0, fast = 0, frames = 0, fAcc = 0, fps = 0, raf = 0, snapNext = true;
  const labelPos = Array.from({ length: SLICES }, () => ({ x: 0, y: 0 }));
  // 玻璃落地：往前滚过落地的那一刻时，地面的冲击波和镜头的一震按真实时间放完（两秒内散尽，不留状态）。
  // 玻璃本身的位置仍然是时间轴的纯函数；往回滚、跳转（一帧走得太远）都不触发
  // hitT（落地的剧情时间）随「玻璃」的滑块变，在 retune() 里算
  const hitAt = giant.impacts().map(() => -1e9), ages = hitAt.map(() => 99); let hitPrevT = 0;
  function loop(now) { raf = requestAnimationFrame(loop); frame(now); }
  function frame(now) {
    const dt = Math.min(0.1, Math.max(0, (now - last) / 1000)); last = now;   // 不许是负数：阻尼的系数会变成负的，镜头一帧就飞到无穷远
    if (!onScreen || document.hidden || paused) return;
    if (!reduce) time += dt;
    city.uniforms.uTime.value = time; post.grade.uniforms.uTime.value = time;
    const dT = T - hitPrevT;
    if (snapNext || dT < 0 || dT >= .02) hitAt.fill(-1e9);
    else if (!reduce && dT > 0) hitT.forEach((h, j) => { if (hitPrevT < h && T >= h) hitAt[j] = time; });
    hitPrevT = T;
    let shX = 0, shZ = 0;
    hitAt.forEach((h, j) => {
      const a = time - h; ages[j] = a;
      if (a < 1.6) { const e = Math.exp(-a * 5.5) * (0.7 + 0.3 * j / Math.max(1, hitAt.length - 1)); shX += e * Math.sin(a * 44); shZ += e * Math.sin(a * 31 + 1.3); }
    });
    giant.hits(ages);
    // 观察：这一刻整台显微镜的样子（进度 O 的纯函数）
    const watching = watch >= 0 && !!observer; let op = null;
    if (observer) observer.group.visible = watching;
    if (watching) {
      renderer.toneMappingExposure = expoBase * lerp(1, TN.obsExposure, sstep(0, 0.2, O));
      op = observer.apply(O, time, renderer.toneMappingExposure);
    }
    // 停在切面上时：悬停和选中
    const rest = T > 0.955 && !override;
    if (snapNext) back = null;
    if (back) { [back.u, back.v] = follow(back.u, back.v, 0, TN.returnTime / 3.6, dt); if (back.u < 2e-4) back = null; }   // 放回去：镜头、切片、明暗由同一条缓动带着走
    const wave = inviting(rest && !watching && focus < 0 && hover < 0 && !back && T > .985, dt);
    if (!rest || focus >= 0 || mouse.x > 5) {
      if (hover >= 0) { hover = -1; dirty = true; }
      if (host.style.cursor) host.style.cursor = '';
    } else if (pointerChanged || !labelsOn) {
      pointerChanged = false;
      ray.setFromCamera(mouse,camera);
      const h = giant.pick(ray);
      if (h !== hover) { hover = h; dirty = true; }
      host.style.cursor = h >= 0 ? 'pointer' : '';
    }
    if (!rest && focus >= 0 && !(watching && T > 0.955)) setFocus(-1);
    let fp = null, ft = null, moving = false, isolated = 0;
    giant.slabs.forEach((s, i) => {
      const tg = i === focus ? 1 : i === hover ? 0.12 : wave ? wave(i) * TN.invite : 0; const d = tg - s.hv;
      if (back && i !== hover) { s.hv = back.hv[i] * back.u; moving = true; }
      else if (Math.abs(d) > 0.0005) { s.hv += d * (reduce ? 1 : Math.min(1, dt * 6.5)); moving = true; }
      s.group.position.z = s.baseZ + s.hv * depth * 1.12;
      s.mat.uniforms.uHover.value = Math.min(1, s.hv * 6);
      const gl = s.mat.uniforms.uGlow, glT = focus >= 0 ? 0 : i === hover ? 1 : wave ? wave(i) * Math.min(1, TN.invite * 8) : 0;   // 夹着它的玻璃亮起来：指着它，或者轮到它
      gl.value += (glT - gl.value) * (reduce ? 1 : Math.min(1, dt * 14));
      const others = focus >= 0 ? focus : hover;
      const dimT = others >= 0 && i !== others ? (focus >= 0 ? lerp(TN.inactiveDim, 0.5, watching ? sstep(0.02, 0.2, O) : 0) : 0.7) : 1;
      const dim = s.mat.uniforms.uDim;
      if (back && others < 0) dim.value = lerp(1, back.dim[i], back.u); else dim.value += (dimT - dim.value) * (reduce ? 1 : Math.min(1, dt * 6));
      s.group.visible = dim.value > .012;
      isolated = Math.max(isolated,s.hv);
      if (i === focus) {
        v3.set((s.a + s.b) / 2 + s.group.position.x, s.center.y, s.center.z + s.group.position.z); giant.group.localToWorld(v3);
        ft = v3.clone(); fp = v3.clone().addScaledVector(worldX, giant.half * K * 5.1).addScaledVector(worldZ, giant.half * K * 0.9); fp.y += 60;
      }
      if (i === watch && watching) {
        // 被送走的那一片：在它被抽出来的位置上，再乘上显微镜给的刚体运动（世界坐标里的平移和翻转）
        const W = observer.motion(op);
        s.group.matrixAutoUpdate = false; s.group.matrix.copy(Ginv).multiply(W).multiply(G).multiply(tmpM.makeTranslation(s.group.position.x, 0, s.group.position.z)); s.group.matrixWorldNeedsUpdate = true;
        observer.shadowOf(tmpM.copy(W).multiply(tmpM2.makeTranslation(slide0.x, slide0.y + observer.meta.slide.size / 2, slide0.z)), op.fly > 0.5);
        if (O > 0 && O < 1) moving = true;
      }
    });
    giant.isolate(sstep(.14,.87,isolated));
    // 镜头：跟着时间轴，带一点阻尼和指针视差
    par.lerp(mouse.x > 5 || reduce ? v3b.set(0, 0, 0) : mouse, 1 - Math.exp(-dt*2.45));
    let tp = fp || v3.copy(camPos), tt = ft || camTgt, rate = fp || focusWas ? 5.7 : 21.4;
    if (watching && override) { tp = v3.copy(camPos); tt = camTgt; fovGoal = fovNow; rate = 21.4; }
    else if (watching && cameraAt) { const c = cameraAt(O); tp = v3.set(c[0], c[1], c[2]); tt = v3c.set(c[3], c[4], c[5]); fovGoal = c[6]; }
    // 观察轨已有连续曲线。再次阻尼会让镜头落后于玻片，且与刷新率相关。
    const k = snapNext || reduce || (watching && !override) ? 1 : 1 - Math.exp(-dt * rate);
    if (camera.position.distanceToSquared(tp) > 1e-7 || tgtNow.distanceToSquared(tt) > 1e-7) moving = true;
    if (watching && !override && cameraAt) {
      // 抽片的镜头还没停稳就接着往下滚：把没走完的那一点余量按原来的快慢放完，不在半路刹住
      if (snapNext || reduce) lead = null;
      if (lead) { const e = Math.exp(-dt * 5.7); lead.p.multiplyScalar(e); lead.t.multiplyScalar(e); lead.f *= e; if (lead.p.lengthSq() < 1e-4 && lead.t.lengthSq() < 1e-4) lead = null; else { tp.add(lead.p); tt.add(lead.t); fovGoal += lead.f; moving = true; } }
    }
    if (back && !fp) { camera.position.lerpVectors(tp, back.p, back.u); tgtNow.lerpVectors(tt, back.t, back.u); moving = true; snapNext = false; }
    else { camera.position.lerp(tp, k); tgtNow.lerp(tt, k); snapNext = false; }
    if (!fp && focusWas && camera.position.distanceToSquared(tp) < 4) focusWas = false;
    const dist = camera.position.distanceTo(room.group.position);
    if (Math.abs(dist - camDist) > 0.5) { camDist = dist; city.update(time, scanNow, camDist); }
    camera.near = Math.min(12, Math.max(0.08, (dist - 9) * 0.035)); camera.far = 16000;
    const a = camera.aspect, f0 = (fp ? 30 : fovNow) * TN.fov;
    const open = override || fp ? 0 : sstep(SEG.slice[0]+CUT*(SEG.slice[1]-SEG.slice[0]),SEG.slice[1],T);
    const width = lerp(1,1.38,open);
    // 抽出单片时改变焦距也改变物距。平滑取景高度，避免切换镜头时突然缩小。
    const tan = Math.tan(f0*Math.PI/360)*Math.max(1,width/a);
    const goal = tan*tp.distanceTo(tt);
    framing = back && !fp ? lerp(goal, back.f, back.u) : fp || focusWas ? lerp(framing,goal,k) : goal;
    const lens = fp || focusWas ? framing / Math.max(.01,camera.position.distanceTo(tgtNow)) : tan;
    camera.fov = Math.min(101, 2*Math.atan(lens)*180/Math.PI);
    if (watching) { fovObs += (fovGoal - fovObs) * k; camera.fov = fovObs; }   // 观察时视野角直接取关键帧：最后一帧必须分毫不差
    camera.updateProjectionMatrix();
    camera.lookAt(tgtNow);
    parK += ((fp || watching ? 0 : 1) - parK) * (1 - Math.exp(-dt * 4));   // 指针视差淡入淡出：选中、放回去时镜头不会顿一下
    if (!reduce && !watching && parK > .001) { const amt = parK * TN.parallax * Math.min(1, dist / 40) * Math.min(1, camera.fov / 32); camera.rotateY(-par.x * 0.012 * amt); camera.rotateX(par.y * 0.008 * amt); }
    if (shX || shZ) { camera.rotateX(shX * 0.0056 * TN.shake); camera.rotateZ(shZ * 0.0019 * TN.shake); }   // 落地那一震：上下一顿，带一点侧倾
    if (shadowDirty) { renderer.shadowMap.needsUpdate = true; shadowDirty = false; }
    observer?.render();
    if (!reduce || dirty || moving) { renderer.info.reset(); post.composer.render(); dirty = false; }
    // 切片的编号（页面元素，由 main.js 摆放）
    if (rest && !watching) {
      camera.updateMatrixWorld();
      giant.slabs.forEach((s, i) => { v3.set((s.a + s.b) / 2 + s.group.position.x, fig.boxAll.max.y + 0.05, giant.cz + s.group.position.z); giant.group.localToWorld(v3).project(camera); labelPos[i].x = (v3.x * 0.5 + 0.5) * VW; labelPos[i].y = (-v3.y * 0.5 + 0.5) * VH; });
      onSlices({ show: true, pos: labelPos, hover, focus, ids: giant.shown, glow: giant.slabs.map((s) => s.mat.uniforms.uGlow.value) });
    } else if (labelsOn) onSlices({ show: false, pos: labelPos, hover: -1, focus: -1 });
    labelsOn = rest && !watching;
    // 屏幕上那一页的四个角落在窗口的哪里（main.js 用它把真实的页面贴上去）
    if (watching) {
      camera.updateMatrixWorld(); const pts = observer.corners(); let front = true;
      const quad = pts.map((p) => { if (v3.copy(p).applyMatrix4(camera.matrixWorldInverse).z > -1) front = false; v3.copy(p).project(camera); return [(v3.x * 0.5 + 0.5) * VW, (-v3.y * 0.5 + 0.5) * VH]; });
      onObserver({ o: O, hole: observer.screen.hole, quad, front, clear: front && !observer.blocked(camera.position, pts), pose: op });
    }
    // 自适应画质：持续掉帧就降低分辨率
    fAcc += dt; frames++;
    if (frames >= 40) {
      const avg = fAcc / frames; fps = 1 / avg; frames = 0; fAcc = 0;
      if (avg > 1 / 44) { if (++slow >= 2 && PR > quality.dprMin) { PR = Math.max(quality.dprMin, PR - 0.2); renderer.setPixelRatio(PR); post.setPixelRatio(PR); city.uniforms.uPx.value = pts.uniforms.uPx.value = PR; slow = 0; } }
      else slow = 0;
    }
  }
  let paused = false, focusWas = false, labelsOn = false, shadowDirty = true, pointerChanged = true;
  function pointerAt(e) {
    const b = host.getBoundingClientRect();
    return new THREE.Vector2(((e.clientX-b.left)/b.width)*2-1, 1-((e.clientY-b.top)/b.height)*2);
  }
  host.addEventListener('pointermove', e => {
    if (e.pointerType === 'touch') return;
    mouse.copy(pointerAt(e)); pointerChanged = true;
  });
  host.addEventListener('pointerleave', () => mouse.set(9, 9));
  // 放回去：从这一刻的镜头和切片出发，缓缓回到一排切片面前（u：1 → 0）
  let back = null, lead = null, parK = 1;
  // 还没选的时候，切片从头到尾轻轻亮起一遍，过一会儿再来一遍：告诉人这些可以点。有人指着、选中、走开就停
  let waveT = 0;
  function inviting(on, dt) {
    if (!on || reduce || !(TN.invite > 0)) { waveT = -0.9; return null; }
    waveT += dt; if (waveT > TN.inviteEvery) waveT = 0;
    const ids = giant.shown;
    return (i) => { const k = ids.indexOf(i); if (k < 0) return 0; const x = (waveT - .35 - k * .16) / .26; return Math.exp(-x * x); };
  }
  function setFocus(i) {
    if (i === focus) return; if (watch >= 0 && i !== watch) release();
    back = i < 0 && !reduce ? { u: 1, v: 0, p: camera.position.clone(), t: tgtNow.clone(), f: framing, hv: giant.slabs.map((s) => s.hv), dim: giant.slabs.map((s) => s.mat.uniforms.uDim.value) } : null;
    focus = i; if (i >= 0) { hover = -1; focusWas = true; } dirty = true; onSelect(i); }
  renderer.domElement.addEventListener('click', e => {
    if (T <= .955 || override || watch >= 0) return;
    if (focus >= 0) return setFocus(-1);
    ray.setFromCamera(pointerAt(e),camera);
    const i = giant.pick(ray);
    if (i >= 0) setFocus(i);
  });

  // ---------- 观察（THE OBSERVER） ----------
  const G = new THREE.Matrix4(), Ginv = new THREE.Matrix4(), tmpM = new THREE.Matrix4(), tmpM2 = new THREE.Matrix4(), slide0 = new THREE.Vector3(), v3c = new THREE.Vector3(); let fovGoal = 30;
  // 把第 i 片的切口交给显微镜。要烘贴图、读回亮度，会占掉一两帧
  let ready = -1;
  function section(i) {
    const s = giant.slabs[i], face = s.caps.at(-1), cap = face?.material.uniforms;
    // 末片只有内侧切口。它和邻片共用同一刀，从不同组织取景。
    observer.setSection(cap?.uTex?.value || null, cap?.uMask?.value || null, giant.half * 2 * K, giant.cy * K, face?.position.x < s.a);
    ready = i;
  }
  // 显微镜第一次真的画出来时，显卡要现收模型、现备管线，会顿上近十分之一秒。
  // 所以停在目录页、画面不动的时候，先在同一帧里替它画两遍（化入的和化完的），再把原来的画面盖回去，看不出来
  let warmed = false;
  function warm() {
    if (warmed || !observer || watch >= 0 || paused) return false; warmed = true;
    const ev = renderer.toneMappingExposure; observer.group.visible = true;
    for (const o of [.02, .5, .7]) { observer.apply(o, time, ev); observer.render(); post.composer.render(); }
    observer.apply(0, time, ev); observer.group.visible = observer.track.visible = false; renderer.info.reset(); post.composer.render(); last = performance.now();
    return true;
  }
  // 选中以后、画面停稳时就把这些做完，真的滚起来时一帧不掉
  function prepare(i) {
    if (!observer || watch >= 0 || ready === i || !giant.slabs[i] || giant.slabs[i].gone) return false;
    section(i); observer.group.visible = true; observer.apply(0, time, renderer.toneMappingExposure); observer.render(); observer.group.visible = false; observer.track.visible = false;
    return true;
  }
  // 把第 i 片送去观察。instant：不是从抽出切片的镜头接过来的（Direct 直接跳到这一段），起点的镜头现算
  function observe(i, instant = false) {
    const s = giant.slabs[i]; if (!observer || !s || s.gone || watch >= 0 || T <= 0.955) return false;
    if (focus !== i) setFocus(i);
    giant.group.updateMatrixWorld(true); G.copy(giant.group.matrixWorld); Ginv.copy(G).invert();
    slide0.set((s.a + s.b) / 2 + s.group.position.x, 0, giant.cz + s.baseZ + depth * 1.12).applyMatrix4(G);   // 它下沿的中点
    observer.route(slide0);
    if (ready !== i) section(i);
    if (instant) s.hv = 1;
    {   // 观察轨从「抽出来、停稳了」的那个取景出发；镜头要是还在路上，差的那一点记进 lead，见 frame()
      const c = new THREE.Vector3((s.a + s.b) / 2 + s.group.position.x, s.center.y, s.center.z + s.baseZ + depth * 1.12).applyMatrix4(G);
      const e = c.clone().addScaledVector(worldX, giant.half * K * 5.1).addScaledVector(worldZ, giant.half * K * 0.9); e.y += 60;
      const f = Math.min(101, 2 * Math.atan(Math.tan(30 * TN.fov * Math.PI / 360) * Math.max(1, 1 / camera.aspect)) * 180 / Math.PI);
      obsFrom = [0, e.toArray(), c.toArray(), f];
      lead = instant || reduce ? null : { p: camera.position.clone().sub(e), t: tgtNow.clone().sub(c), f: camera.fov - f };
      fovObs = instant ? f : camera.fov;
    }
    back = null; fovGoal = fovObs; watch = i; O = 0; rebuildKeys(); dirty = true; return true;
  }
  function release() {
    if (watch < 0) return;
    const s = giant.slabs[watch]; s.group.matrixAutoUpdate = true; s.group.quaternion.identity(); s.group.position.y = 0;
    observer?.shadowOf(tmpM, false);
    if (observer) observer.track.visible = false;
    renderer.toneMappingExposure = expoBase;
    watch = -1; O = 0; obsFrom = null; focusWas = true; dirty = true; rebuildKeys();
  }
  // 显微镜不在开场的必经之路上：快滚到切面时才去取（约 9 MB），取到之前「置于镜下」不亮
  let obsP = null;
  function needObserver() {
    return (obsP ||= loadObserver(import.meta.env.BASE_URL + 'models/').then(async (model) => {
      const ob = makeObserver(model, { renderer, city, shared, anchor: OBS_AT, low: quality.low });
      scene.add(ob.group, ob.track); ob.screen.setAspect(camera.aspect); ob.retune(TN);
      ob.group.visible = ob.track.visible = true; ob.apply(0.75, time, 1); ob.render();        // 着色器、深度图、屏幕的内容都先走一遍
      try { await renderer.compileAsync(scene, camera); ob.apply(.04, time, 1); await renderer.compileAsync(scene, camera); } catch { /* 编译不了就等第一次用到时再编 */ }   // 第二遍：化入时用的那一套
      ob.apply(0, time, 1); ob.track.visible = false; observer = ob; rebuildKeys(); apply(T); return ob;
    }).catch((e) => { console.warn('observer', e); return null; }));
  }

  // 显卡把画面收回去的时候（切换显卡、内存吃紧）：等它还回来就重新载入，免得停在一张黑屏上
  renderer.domElement.addEventListener('webglcontextlost', (e) => { e.preventDefault(); cancelAnimationFrame(raf); onLost(); });
  renderer.domElement.addEventListener('webglcontextrestored', () => location.reload());

  retune();
  apply(0); camera.position.copy(camPos); tgtNow.copy(camTgt);
  // 先把所有阶段的着色器编译好、贴图传上去，免得第一次滚到那里时卡一下
  onProgress(0.94, '预热');
  { const vis = [room.group.visible, giant.group.visible, pts.points.visible];
    room.group.visible = giant.group.visible = pts.points.visible = true; giant.fx.forEach((b) => (b.visible = true));
    try { await renderer.compileAsync(scene, camera); } catch { renderer.compile(scene, camera); }
    [room.group.visible, giant.group.visible, pts.points.visible] = vis; giant.fx.forEach((b) => (b.visible = false)); }
  apply(0);
  onProgress(1, '');
  raf = requestAnimationFrame(loop);

  return {
    canvas: renderer.domElement, camera, renderer, scene, city, giant, room, roomFig, slices: SLICES,
    stats: () => ({ fps: +fps.toFixed(1), dpr: +PR.toFixed(2), calls: renderer.info.render.calls, tris: renderer.info.render.triangles, points: pts.count, ...renderer.info.memory }),
    setT(t) { T = clamp01(t); apply(T); },
    get t() { return T; }, storyT: () => (watch >= 0 ? 1 + O : T),   // Direct 里，观察那一段记作剧情时间 1…2
    // 观察：needObserver() 取模型；observe(i) 开始；setO(进度)；release() 放回去
    needObserver, prepare, warm, get observer() { return observer; }, observe, release, get watching() { return watch; },
    setO(o) { O = clamp01(o); dirty = true; }, get o() { return O; },
    step(n = 1) { for (let i = 0; i < n; i++) frame(Math.max(last, performance.now()) + 16.7); },   // 开发用：不等浏览器，立刻走几帧（面板在后台时动画帧很慢）
    pause(v) { paused = !!v; last = performance.now(); dirty = true; },   // 页面盖住了整个画面：不用再画
    specimen: (size) => observer?.screen.image(size), setTint: (rgb) => observer?.screen.setTint(rgb),
    snap() { snapNext = true; dirty = true; },
    invite() { waveT = Math.max(waveT, 0) > 1.6 || waveT < 0 ? 0 : waveT; },   // 马上亮一遍（在目录页往下滚、又什么都没选的时候）
    focus: setFocus, get focused() { return focus; },
    // Direct 用：v = [位置, 看向, 视野角（可省）]，null 回到时间轴上的镜头
    view(v) { override = v ? [...v[0], ...v[1], v[2] ?? fovNow] : null; apply(T); snapNext = true; },
    getView() { return [camera.position.toArray().map((x) => +x.toFixed(3)), tgtNow.toArray().map((x) => +x.toFixed(3)), +fovNow.toFixed(2)]; },
    // 时间轴上的镜头（override 之外）：给 Direct 显示「这一刻」的取景
    timelineView(t = watch >= 0 ? 1 + O : T) { const c = t > 1.0005 && cameraAt ? cameraAt(t - 1) : camAtRaw(Math.min(1, t), keys); return [c.slice(0, 3), c.slice(3, 6), c[6]]; },
    capture(maxW = 960) { post.composer.render(); const src = renderer.domElement, k = Math.min(1, maxW / src.width), c = document.createElement('canvas'); c.width = Math.round(src.width * k); c.height = Math.round(src.height * k); c.getContext('2d').drawImage(src, 0, 0, c.width, c.height); return c; },
    pick(x, y) { const b = host.getBoundingClientRect(); ray.setFromCamera(new THREE.Vector2(((x - b.left) / b.width) * 2 - 1, -((y - b.top) / b.height) * 2 + 1), camera); return giant.group.visible ? giant.pick(ray) : -1; },
    get tune() { return TN; }, retune,
    get keys() { return [...keys.map((k) => ({ t: k.t, pos: k.v.slice(0, 3), look: k.v.slice(3, 6), fov: k.v[6], custom: !!k.custom })), ...(watch >= 0 ? okeys.slice(1) : []).map((k) => ({ t: 1 + k.t, pos: k.v.slice(0, 3), look: k.v.slice(3, 6), fov: k.v[6], custom: !!k.custom }))]; },
    dispose() { cancelAnimationFrame(raf); ro.disconnect(); renderer.dispose(); },
  };
}
