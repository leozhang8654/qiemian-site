// 《切面》的场景总控：一个房间、一座城市、同一个人。
// 房间里的人 → 镜头退出玻璃，看见整座夜里的城市 → 扫描波从房间向外，把城市一层层还原成数据
// → 点云收拢，重组成同一个坐着的人 → 切开。
// 对外的 P：setT、retune、view、getView、capture、pick、camera、storyT（Direct mode 用的就是这些）。
import * as THREE from 'three';
import { buildCity, HOME } from './city.js';
import { rng } from './citygeo.js';
import { loadFigure, makeRoomFigure, makeGiant } from './figure.js';
import { buildPoints } from './points.js';
import { buildRoom } from './room.js';
import { makePost } from './post.js';
import { SEG, CUT, chapterAt, clamp01, lerp, sstep, within, easeInOut, setPace } from './timeline.js';

const FIG_RY = Math.PI / 2;                       // 人朝东坐。镜头从头到尾都在他的左前方（东北）
const FIG_POS = new THREE.Vector3(-4.4, 0, -1.2); // 人在房间里的位置（房间局部坐标）：靠着西面的玻璃，城市在他身后脚下
const K = 480;                                    // 重组出来的人放大多少倍（坐高约 600 米）
const SLICES = 9;

export async function createWorld(host, { quality, tune = {}, defaults = {}, reduce = false, onState = () => {}, onProgress = () => {}, onSlices = () => {}, onSelect = () => {}, onLost = () => {}, onPace = () => {} } = {}) {
  const TN = { ...defaults, ...tune, cams: [...(tune.cams || [])] };
  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', alpha: false });
  if (!renderer.capabilities.isWebGL2) throw new Error('webgl2');
  let PR = Math.min(devicePixelRatio || 1, quality.dprMax); renderer.setPixelRatio(PR);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap; renderer.shadowMap.autoUpdate = false;
  renderer.info.autoReset = false;
  host.prepend(renderer.domElement); renderer.domElement.setAttribute('aria-hidden', 'true');
  const scene = new THREE.Scene(); scene.background = new THREE.Color('#010203');
  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 16000);

  // ---------- 城市和人物一起准备 ----------
  const R = rng(77);
  // 城市的规划参数在打开时用一次（Direct 的「城市的规划」，改完要刷新页面）
  const city = buildCity({ low: quality.low, msaa: quality.samples > 0, pixelRatio: PR, pointBudget: quality.points, onProgress: (p) => onProgress(0.72 * p, '生成城市'),
    gen: { hmax: TN.cityHmax, dome: TN.cityDome, park: TN.cityPark } });
  scene.add(city.group);
  const [fig] = await Promise.all([loadFigure(import.meta.env.BASE_URL + 'models/figure.glb'), city.ready]);
  onProgress(0.8, '安放人物');
  const roomFig = makeRoomFigure(fig);
  const room = buildRoom({ figure: roomFig.mesh, figPos: FIG_POS, figRot: FIG_RY, mirror: !quality.low });
  scene.add(room.group);
  const shared = { uReveal: { value: 1e9 }, uTime: city.uniforms.uTime, uOp: { value: 1 }, uCap: { value: 0 }, uKey: { value: new THREE.Vector3(0.52, 0.62, 0.58).normalize().applyAxisAngle(new THREE.Vector3(0, 1, 0), FIG_RY) } }; // 主光从他的左前上方来（镜头这一侧）
  const giant = makeGiant(fig, renderer, { slices: SLICES, K, shared });
  giant.group.position.set(HOME.x, 0, HOME.z); giant.group.rotation.y = FIG_RY; giant.group.visible = false; scene.add(giant.group);
  await new Promise((r) => setTimeout(r, 0)); onProgress(0.88, '整理点云');
  const pts = buildPoints({ city, fig, K, ry: FIG_RY, origin: { x: HOME.x, z: HOME.z }, pixelRatio: PR, rnd: R });
  pts.points.visible = false; scene.add(pts.points);

  // 房间里的反射：在房间的位置把城市拍成一张环境贴图
  { const cubeRT = new THREE.WebGLCubeRenderTarget(256, { type: THREE.HalfFloatType });
    const cube = new THREE.CubeCamera(3, 12000, cubeRT); cube.position.set(HOME.x, HOME.floorY + 1.5, HOME.z);
    room.group.visible = false; cube.update(renderer, scene); room.group.visible = true;
    const pm = new THREE.PMREMGenerator(renderer); const env = pm.fromCubemap(cubeRT.texture).texture; cubeRT.dispose();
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
  // 一条连续的后退：从人的面前（他的左前方）退出东面的玻璃，离开塔顶，一路升到城市东北方的高处。
  // 停下来的那个画面是城市的主镜头：塔在画面中上部，放射大道从四面汇向它，城市一直铺到地平线，地平线在画面最上面一条。
  const keys0 = [
    // 开场：镜头在人的左前方、略高，略微俯视。人在画面右侧三分之一，身后是玻璃转角和脚下铺开的城市；面前留空放题目
    [0.0, RL(-1.72, 1.64, -3.43), RL(FT[0] + 0.3, 0.74, FT[2] + 0.33), 31],  // 整个人连同脚和落在地毯上的影子都在画面里，四周再留一点房间（负责人说原来贴得太近）
    [0.1, RL(0.3, 1.5, -4.25), RL(FT[0] + 0.5, 0.76, FT[2] + 0.36), 34],
    [0.128, RL(0.8, 1.55, -5.3), RL(FT[0] + 0.8, 0.8, FT[2] + 0.46), 34],          // 穿过北面的玻璃（两根竖框之间）
    [0.158, RL(6, 4, -26), RL(0, 0.8, 0), 34],
    [0.2, RL(120, 26, -190), RL(0, -30, 0), 34],                                  // 塔顶和它脚下的城市
    [0.238, [800, 470, -340], [-80, 300, 30], 36],
    [SEG.city[0], [1480, 420, -660], [-240, 262, 100], 36],                       // 主镜头：和塔顶差不多高，房间那一点光正好在地平线上
    [SEG.city[1], [1370, 408, -850], [-240, 258, 100], 36],                       // 停留时缓缓横移
    [0.44, [1750, 860, -1000], [-110, 90, 40], 36],                               // 波出发以后再升高一点，看得见一圈圈的状态
    [0.52, [1800, 1160, -900], [-20, 20, -40], 38],
    [SEG.scan[1], [1750, 1250, -900], [0, 0, -60], 38],
    [SEG.data[1], [1720, 1180, -930], [0, 60, -20], 36],
    [0.76, GL(520, 470, 1680), GL(0, 250, 20), 33],
    [SEG.morph[1], GL(470, 330, 1440), GL(0, 300, 30), 30],
    [SEG.figure[1], GL(540, 322, 1400), GL(0, 300, 30), 30],
    // 玻璃落下时镜头几乎不动，只微微后退、抬高，让上方留出玻璃砸下来的空间；拉开以后才转到侧面
    [SEG.slice[0] + CUT * (SEG.slice[1] - SEG.slice[0]), GL(640, 345, 1530), GL(0, 318, 20), 31],
    [0.942, GL(1000, 355, 1240), GL(0, 295, 20), 30],
    [SEG.slice[1], GL(1380, 372, 880), GL(0, 290, 0), 30],
    [1.0, GL(1410, 378, 840), GL(0, 290, 0), 30],
  ];
  let keys = [];
  function rebuildKeys() {
    keys = keys0.map((k) => ({ t: k[0], v: [...k[1], ...k[2], k[3]] }));
    for (const [u, cp, ct, fv] of TN.cams || []) {   // 负责人在 Direct 里定的镜头：[剧情时间, 位置, 看向, 视野角（可省）]
      const i = keys.findIndex((k) => Math.abs(k.t - u) < 0.006);
      if (i >= 0) keys[i] = { t: keys[i].t, v: [...cp, ...ct, fv ?? keys[i].v[6]], custom: true };
      else { keys.push({ t: u, v: [...cp, ...ct, fv ?? camAtRaw(u, keys)[6]], custom: true }); keys.sort((a, b) => a.t - b.t); }
    }
    // 每个分量的切线：保形（单调）三次插值，穿过关键帧时不停顿，也不会来回摆
    const n = keys.length;
    for (let i = 0; i < n; i++) {
      keys[i].m = keys[i].v.map((_, c) => {
        if (i === 0 || i === n - 1) return 0;
        const d0 = (keys[i].v[c] - keys[i - 1].v[c]) / (keys[i].t - keys[i - 1].t), d1 = (keys[i + 1].v[c] - keys[i].v[c]) / (keys[i + 1].t - keys[i].t);
        return d0 * d1 <= 0 ? 0 : (2 * d0 * d1) / (d0 + d1);
      });
    }
  }
  function camAtRaw(t, ks) {
    let i = 0; while (i < ks.length - 2 && t > ks[i + 1].t) i++;
    const a = ks[i], b = ks[i + 1], h = b.t - a.t, u = clamp01((t - a.t) / h), u2 = u * u, u3 = u2 * u;
    return a.v.map((p, c) => (2 * u3 - 3 * u2 + 1) * p + (u3 - 2 * u2 + u) * h * (a.m ? a.m[c] : 0) + (-2 * u3 + 3 * u2) * b.v[c] + (u3 - u2) * h * (b.m ? b.m[c] : 0));
  }

  // ---------- 可调参数（Direct mode 的滑块） ----------
  const C = (r, g, b) => new THREE.Color(r, g, b);
  const NIGHT = { glow: C(0.03, 0.034, 0.03), hor: C(0.012, 0.019, 0.022), fog: C(0.009, 0.014, 0.016), zen: C(0.002, 0.004, 0.007) };
  const DATA = { glow: C(0.006, 0.02, 0.017), hor: C(0.008, 0.016, 0.016), fog: C(0.004, 0.008, 0.008), zen: C(0.001, 0.003, 0.004) };
  function retune(patch = {}) {
    Object.assign(TN, patch); if (patch.cams) TN.cams = patch.cams.map((c) => [c[0], [...c[1]], [...c[2]], ...(c[3] != null ? [c[3]] : [])]);
    post.grade.uniforms.uGrain.value = reduce ? TN.grain * 0.5 : TN.grain; post.grade.uniforms.uVig.value = TN.vignette; post.grade.uniforms.uTint.value = TN.tint;
    city.uniforms.uWin.value = 1.2 * TN.winBright; city.uniforms.uStreet.value = TN.streetBright;
    pts.uniforms.uSizeK.value = TN.pointSize;
    post.grade.uniforms.uCA.value = 0.0003 * TN.ca;
    // 房间里的人偶
    const M = roomFig.mats;
    M.body.color.set(TN.figColor); M.body.roughness = TN.figRough; M.body.clearcoat = TN.figCoat; M.body.clearcoatRoughness = TN.figCoatRough;
    M.joint.color.set(TN.jointColor); M.joint.roughness = TN.jointRough;
    Object.values(M).forEach((m) => { m.envMapIntensity = TN.figEnv; }); roomFig.u.uAOk.value = TN.figAO;
    // 巨人和玻璃
    giant.u.uKeyK.value = TN.giantKey; giant.u.uGrooveK.value = TN.giantGroove; giant.u.uLitK.value = TN.giantLit; giant.u.uRimK.value = TN.giantRim; giant.u.uAOg.value = TN.giantAO;
    giant.setGlass(TN); hitT = giant.impacts().map((c) => SEG.slice[0] + c * CUT * (SEG.slice[1] - SEG.slice[0]));
    if (setPace(TN.glassPace)) onPace();
    shadowDirty = true; rebuildKeys(); resize(); apply(T);
  }

  // ---------- 时间轴 ----------
  let scanNow = -1e5, camDist = 1e4, hitT = [];
  let T = 0, override = null, focus = -1, hover = -1, time = reduce ? 31.4 : 0, dirty = true, last = performance.now();
  const camPos = new THREE.Vector3(), camTgt = new THREE.Vector3(), tgtNow = new THREE.Vector3(); let fovNow = 32;
  const depth = fig.boxAll.max.z - fig.boxAll.min.z;
  function apply(t) {
    dirty = true;
    // 扫描波：从房间出发，匀速向外
    const sp = within(SEG.scan, t), scan = t < SEG.scan[0] ? -1e5 : lerp(-40, city.scanEnd, Math.pow(sp, 1.12));
    scanNow = scan; city.update(time, scan, camDist);
    const u = city.uniforms, dk = sstep(0.05, 0.9, sp);
    u.uSkyGlow.value.lerpColors(NIGHT.glow, DATA.glow, dk); u.uSkyHor.value.lerpColors(NIGHT.hor, DATA.hor, dk);
    u.uFogC.value.lerpColors(NIGHT.fog, DATA.fog, dk); u.uSkyZen.value.lerpColors(NIGHT.zen, DATA.zen, dk);
    u.uFogD.value = lerp(0.00036, 0.00022, dk) * TN.fog; u.uDome.value = 1 - dk;
    const mp = within(SEG.morph, t);
    u.uVis.value = TN.cityBright * (1 - 0.45 * sstep(0.2, 1, mp));
    u.uLine.value = 1 - sstep(0.02, 0.5, mp);
    u.uPool.value = sstep(0.5, 1, mp);
    // 房间：波一出发，灯就灭了
    const roomK = 1 - sstep(SEG.scan[0], SEG.scan[0] + 0.012, t);
    room.group.visible = t < SEG.scan[0] + 0.014;
    // 点云 → 人
    pts.uniforms.uMorph.value = mp;
    pts.uniforms.uAlpha.value = (1 - 0.55 * sstep(SEG.morph[1] - 0.03, SEG.figure[0] + 0.025, t)) * (1 - sstep(SEG.slice[0] - 0.014, SEG.slice[0] + 0.012, t));
    pts.uniforms.uGhost.value = 1 - 0.45 * sstep(0.3, 1, mp);
    pts.points.visible = scan > 2.8 * u.uBand.value;
    const q = clamp01((mp - 0.58) / 0.42);
    giant.group.visible = mp > 0.58;
    shared.uReveal.value = q >= 1 ? 1e9 : pts.heightAt(q) - 5;
    // 切开
    // 先是八块玻璃一块块落下（cut），落完才拉开（after）；拉开时玻璃淡掉，切口亮起来
    const cp = within(SEG.slice, t), cut = clamp01(cp / CUT), after = clamp01((cp - CUT) / (1 - CUT)), sep = easeInOut(after);
    giant.layout(sep * TN.sliceGap, sep * TN.sliceShear, cut, sstep(0, 0.45, after), 1 - sstep(0.04, 0.4, after));
    // 画面
    const inCity = sstep(SEG.exit[0], SEG.exit[1], t), inData = sstep(SEG.scan[0], SEG.scan[1], t);
    renderer.toneMappingExposure = TN.exposure * lerp(lerp(1.0, 1.55, inCity), 1.05, inData);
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
  function frame(now) {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.1, (now - last) / 1000); last = now;
    if (!onScreen || document.hidden) return;
    if (!reduce) time += dt;
    city.uniforms.uTime.value = time; post.grade.uniforms.uTime.value = time;
    const dT = T - hitPrevT;
    if (!reduce && dT > 0 && dT < 0.02) hitT.forEach((h, j) => { if (hitPrevT < h && T >= h) hitAt[j] = time; });
    hitPrevT = T;
    let shX = 0, shZ = 0;
    hitAt.forEach((h, j) => {
      const a = time - h; ages[j] = a;
      if (a < 1.6) { const e = Math.exp(-a * 5.5) * (0.7 + 0.3 * j / Math.max(1, hitAt.length - 1)); shX += e * Math.sin(a * 44); shZ += e * Math.sin(a * 31 + 1.3); }
    });
    giant.hits(ages);
    // 停在切面上时：悬停和选中
    const rest = T > 0.955 && !override;
    if (rest && focus < 0 && mouse.x < 5) { ray.setFromCamera(mouse, camera); const h = giant.pick(ray); if (h !== hover) { hover = h; host.style.cursor = h >= 0 ? 'pointer' : ''; dirty = true; } }
    else if (!rest && hover >= 0) { hover = -1; host.style.cursor = ''; }
    if (!rest && focus >= 0) { focus = -1; onSelect(-1); }
    let fp = null, ft = null, moving = false;
    giant.slabs.forEach((s, i) => {
      const tg = i === focus ? 1 : i === hover ? 0.12 : 0; const d = tg - s.hv;
      if (Math.abs(d) > 0.0005) { s.hv += d * (reduce ? 1 : Math.min(1, dt * 5)); moving = true; }
      s.group.position.z = s.baseZ + s.hv * depth * 1.12;
      s.mat.uniforms.uHover.value = Math.min(1, s.hv * 6);
      const others = focus >= 0 ? focus : hover;
      const dimT = others >= 0 && i !== others ? (focus >= 0 ? 0.3 : 0.7) : 1;
      s.mat.uniforms.uDim.value += (dimT - s.mat.uniforms.uDim.value) * (reduce ? 1 : Math.min(1, dt * 6));
      if (i === focus) {
        v3.set((s.a + s.b) / 2 + s.group.position.x, giant.cy, giant.cz + s.group.position.z); giant.group.localToWorld(v3);
        ft = v3.clone(); fp = v3.clone().addScaledVector(worldX, giant.half * K * 4.3).addScaledVector(worldZ, giant.half * K * 0.9); fp.y += 60;
      }
    });
    // 镜头：跟着时间轴，带一点阻尼和指针视差
    par.lerp(mouse.x > 5 || reduce ? v3b.set(0, 0, 0) : mouse, 0.04);
    const tp = fp || v3.copy(camPos), tt = ft || camTgt, k = snapNext || reduce ? 1 : fp || focusWas ? 0.07 : 0.3;
    if (camera.position.distanceToSquared(tp) > 1e-7 || tgtNow.distanceToSquared(tt) > 1e-7) moving = true;
    camera.position.lerp(tp, k); tgtNow.lerp(tt, k); snapNext = false;
    if (!fp && focusWas && camera.position.distanceToSquared(tp) < 4) focusWas = false;
    const dist = camera.position.distanceTo(room.group.position);
    if (Math.abs(dist - camDist) > 0.5) { camDist = dist; city.update(time, scanNow, camDist); }
    camera.near = Math.min(12, Math.max(0.08, (dist - 9) * 0.035)); camera.far = 16000;
    const a = camera.aspect, f0 = (fp ? 30 : fovNow) * TN.fov;
    camera.fov = a >= 1 ? f0 : Math.min(74, 2 * Math.atan(Math.tan((f0 * Math.PI) / 360) * Math.min(2.2, 1 / a)) * 180 / Math.PI);
    camera.updateProjectionMatrix();
    camera.lookAt(tgtNow);
    if (!reduce && !fp) { const amt = TN.parallax * Math.min(1, dist / 40) * Math.min(1, camera.fov / 32); camera.rotateY(-par.x * 0.012 * amt); camera.rotateX(par.y * 0.008 * amt); }
    if (shX || shZ) { camera.rotateX(shX * 0.0056 * TN.shake); camera.rotateZ(shZ * 0.0019 * TN.shake); }   // 落地那一震：上下一顿，带一点侧倾
    if (shadowDirty) { renderer.shadowMap.needsUpdate = true; shadowDirty = false; }
    if (!reduce || dirty || moving) { renderer.info.reset(); post.composer.render(); dirty = false; }
    // 切片的编号（页面元素，由 main.js 摆放）
    if (rest) {
      giant.slabs.forEach((s, i) => { v3.set((s.a + s.b) / 2 + s.group.position.x, fig.boxAll.max.y + 0.05, giant.cz + s.group.position.z); giant.group.localToWorld(v3).project(camera); labelPos[i].x = (v3.x * 0.5 + 0.5) * VW; labelPos[i].y = (-v3.y * 0.5 + 0.5) * VH; });
      onSlices({ show: true, pos: labelPos, hover, focus });
    } else if (labelsOn) onSlices({ show: false, pos: labelPos, hover: -1, focus: -1 });
    labelsOn = rest;
    // 自适应画质：持续掉帧就降低分辨率
    fAcc += dt; frames++;
    if (frames >= 40) {
      const avg = fAcc / frames; fps = 1 / avg; frames = 0; fAcc = 0;
      if (avg > 1 / 44) { if (++slow >= 2 && PR > quality.dprMin) { PR = Math.max(quality.dprMin, PR - 0.2); renderer.setPixelRatio(PR); post.setPixelRatio(PR); city.uniforms.uPx.value = pts.uniforms.uPx.value = PR; slow = 0; } }
      else slow = 0;
    }
  }
  let focusWas = false, labelsOn = false, shadowDirty = true;
  host.addEventListener('pointermove', (e) => { const b = host.getBoundingClientRect(); mouse.set(((e.clientX - b.left) / b.width) * 2 - 1, -((e.clientY - b.top) / b.height) * 2 + 1); });
  host.addEventListener('pointerleave', () => mouse.set(9, 9));
  function setFocus(i) { if (i === focus) return; focus = i; if (i >= 0) { hover = -1; focusWas = true; } dirty = true; onSelect(i); }
  renderer.domElement.addEventListener('click', () => { if (T <= 0.955) return; if (focus >= 0) setFocus(-1); else if (hover >= 0) setFocus(hover); });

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
  raf = requestAnimationFrame(frame);

  return {
    canvas: renderer.domElement, camera, renderer, scene, city, giant, room, roomFig, slices: SLICES,
    stats: () => ({ fps: +fps.toFixed(1), dpr: +PR.toFixed(2), calls: renderer.info.render.calls, tris: renderer.info.render.triangles, points: pts.count, ...renderer.info.memory }),
    setT(t) { T = clamp01(t); apply(T); },
    get t() { return T; }, storyT: () => T,
    snap() { snapNext = true; dirty = true; },
    focus: setFocus, get focused() { return focus; },
    // Direct 用：v = [位置, 看向, 视野角（可省）]，null 回到时间轴上的镜头
    view(v) { override = v ? [...v[0], ...v[1], v[2] ?? fovNow] : null; apply(T); snapNext = true; },
    getView() { return [camera.position.toArray().map((x) => +x.toFixed(3)), tgtNow.toArray().map((x) => +x.toFixed(3)), +fovNow.toFixed(2)]; },
    // 时间轴上的镜头（override 之外）：给 Direct 显示「这一刻」的取景
    timelineView(t = T) { const c = camAtRaw(t, keys); return [c.slice(0, 3), c.slice(3, 6), c[6]]; },
    capture(maxW = 960) { post.composer.render(); const src = renderer.domElement, k = Math.min(1, maxW / src.width), c = document.createElement('canvas'); c.width = Math.round(src.width * k); c.height = Math.round(src.height * k); c.getContext('2d').drawImage(src, 0, 0, c.width, c.height); return c; },
    pick(x, y) { const b = host.getBoundingClientRect(); ray.setFromCamera(new THREE.Vector2(((x - b.left) / b.width) * 2 - 1, -((y - b.top) / b.height) * 2 + 1), camera); return giant.group.visible ? giant.pick(ray) : -1; },
    get tune() { return TN; }, retune,
    get keys() { return keys.map((k) => ({ t: k.t, pos: k.v.slice(0, 3), look: k.v.slice(3, 6), fov: k.v[6], custom: !!k.custom })); },
    dispose() { cancelAnimationFrame(raf); ro.disconnect(); renderer.dispose(); },
  };
}
