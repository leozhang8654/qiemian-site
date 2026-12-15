// THE OBSERVER：选中的切片被送去的那台电子显微镜，和它的显示屏。
// 一台城区大小的仪器（镜柱高约 4.6 公里，是巨人的九倍）。远看是一台显微镜：底座、镜臂、镜筒压在载物台上，物镜下面一张玻片；
// 近看是一台电镜：电子枪、加速管、聚光镜、中间镜、投影镜一节节叠成镜柱，样品舱有闸门，载物台沿导轨把玻片接进去。
// 那张玻片就是切片本身：它本来就夹在两块玻璃之间。
// 模型：public/models/observer.glb（tools/blender/build_observer.py 生成），顶点色是烘好的遮蔽；尺寸在 observer.json，
// 模型和这里的动作读的是同一份数，不会对不上。这里的坐标：原点是镜柱的轴落在地面上的那一点，x 朝东（镜臂那一侧），z 朝南。
// 表面和巨人是同一套语言：一盏主光、烘好的遮蔽、壳上按世界尺度刻的楼层线。所以它和巨人一样，是一座建筑。
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { GLSL_NOISE, GLSL_WORLD } from './citymat.js';
import { pose, clamp01 } from '../observer/sequence.js';
import { makeScreen } from './observer-screen.js';

const KIND = { graphite: 0, alloy: 1, steel: 2, black: 3, coil: 4, line: 5, glass: 6, ceramic: 7 };
const PARTS = ['static', 'glass', 'gate', 'carriage', 'stage', 'cradle', 'latch', 'clip', 'wheelN', 'wheelS'];
const NL = 6;   // 结构上的灯

// 读入模型：每个部件合成一份几何（position、normal、aAO、aKind）
export async function loadObserver(base) {
  const [gltf, meta] = await Promise.all([new GLTFLoader().loadAsync(base + 'observer.glb'), fetch(base + 'observer.json').then((r) => r.json())]);
  const lists = {}; gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    const name = PARTS.includes(o.parent?.name) ? o.parent.name : PARTS.find((p) => o.name === p) || PARTS.find((p) => o.name.startsWith(p));
    if (!name) return;
    (lists[name] ||= []).push({ g: o.geometry, kind: KIND[o.material?.name] ?? 0, m: o.matrixWorld });
  });
  const geos = {}, v = new THREE.Vector3(), nm = new THREE.Matrix3();
  for (const [name, list] of Object.entries(lists)) {
    let vc = 0, ic = 0; for (const { g } of list) { vc += g.attributes.position.count; ic += g.index ? g.index.count : g.attributes.position.count; }
    const P = new Float32Array(vc * 3), N = new Float32Array(vc * 3), A = new Uint8Array(vc * 4), I = new Uint32Array(ic); let v0 = 0, i0 = 0;
    for (const { g, kind, m } of list) {
      const pos = g.attributes.position, nor = g.attributes.normal, col = g.attributes.color; nm.getNormalMatrix(m);
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(m); P.set([v.x, v.y, v.z], (v0 + i) * 3);
        v.fromBufferAttribute(nor, i).applyMatrix3(nm).normalize(); N.set([v.x, v.y, v.z], (v0 + i) * 3);
        const k = (v0 + i) * 4;
        A[k] = col ? Math.round(clamp01(col.getX(i)) * 255) : 255; A[k + 1] = col ? Math.round(clamp01(col.getY(i)) * 255) : 255; A[k + 2] = col ? Math.round(clamp01(col.getZ(i)) * 255) : 128; A[k + 3] = kind;
      }
      const n = g.index ? g.index.count : pos.count;
      for (let i = 0; i < n; i++) I[i0 + i] = v0 + (g.index ? g.index.getX(i) : i);
      v0 += pos.count; i0 += n; g.dispose();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(P, 3)); geo.setAttribute('normal', new THREE.BufferAttribute(N, 3));
    geo.setAttribute('aAO', new THREE.BufferAttribute(A, 4, true));   // r 近处的遮蔽，g 大尺度的遮蔽，b 这一件的深浅，a 材质
    geo.setIndex(new THREE.BufferAttribute(I, 1)); geo.computeBoundingSphere();
    geos[name] = geo;
  }
  return { geos, meta };
}

const OBS_VS = /* glsl */ `
  attribute vec4 aAO; uniform mat4 uShadowM; uniform vec3 uKey;
  varying vec3 vW, vN, vL, vNl; varying vec4 vC; varying vec4 vS;
  void main(){ vL = position; vNl = normal; vC = aAO; vec4 w = modelMatrix*vec4(position, 1.); vW = w.xyz; vN = normalize(mat3(modelMatrix)*normal);
    vS = uShadowM*vec4(w.xyz + vN*(5. - 4.*max(dot(vN, uKey), 0.)), 1.);     // 沿法线让开一点，免得自己挡住自己
    gl_Position = projectionMatrix*viewMatrix*w; }`;
const OBS_FS = /* glsl */ `
  uniform vec3 uKey; uniform sampler2DShadow uShadow; uniform float uShadowK, uShTexel;
  uniform float uKeyK, uAmbK, uEnvK, uSeamK, uLitK, uLineK, uLampK, uHazeK, uRimK, uAOk, uPower, uTop, uIn, uStandby, uFade;
  uniform vec4 uLamp[NL]; uniform vec3 uLampC[NL];
  varying vec3 vW, vN, vL, vNl; varying vec4 vC; varying vec4 vS;
  ${GLSL_NOISE}
  ${GLSL_WORLD}
  // 和巨人壳上的线同一个画法：一条细线在一个像素里占几成。近看是清楚的缝，远了自然淡掉，不成点阵
  float gline(float c, float hw){ float w = max(fwidth(c), 1e-5), d = abs(fract(c + .5) - .5); return clamp((min(d + .5*w, hw) - max(d - .5*w, -hw))/w, 0., 1.); }
  float shade(){
    vec3 p = vS.xyz/vS.w;
    if (p.x < .002 || p.x > .998 || p.y < .002 || p.y > .998 || p.z > 1.) return 1.;
    float s = 0., z = p.z - .0006;
    for (int i = 0; i < 4; i++) { vec2 o = vec2(i < 2 ? -.75 : .75, mod(float(i), 2.) < .5 ? -.75 : .75)*uShTexel; s += texture(uShadow, vec3(p.xy + o, z)); }
    return s*.25;
  }
  void main(){
    vec3 N = dot(vN, vN) > 1e-12 ? normalize(vN) : vec3(0., 1., 0.); if (!gl_FrontFacing) N = -N;
    vec3 V = normalize(cameraPosition - vW);
    int k = int(vC.a*255. + .5);
    float aoF = mix(1., smoothstep(0., .8, vC.r), uAOk), aoB = mix(1., smoothstep(.03, .6, vC.g), uAOk);
    float ao = aoF*(.3 + .7*aoB);
    vec3 alb = vec3(.1,.106,.11); float rough = .66, metal = 0., ks = 1.;
    if (k == 1) { alb = vec3(.42,.44,.44); rough = .38; metal = .7; ks = .7; }
    else if (k == 2) { alb = vec3(.62,.64,.63); rough = .25; metal = 1.; ks = .15; }
    else if (k == 3) { alb = vec3(.013,.014,.015); rough = .5; ks = .35; }
    else if (k == 4) { alb = vec3(.4,.27,.16); rough = .42; metal = 1.; ks = 0.; }
    else if (k == 7) { alb = vec3(.56,.58,.55); rough = .28; ks = .2; }
    else if (k == 5) { alb = vec3(.01); ks = 0.; }
    alb *= 1. + (vC.b - .5)*.2;
    // 壳上的线：每 4.2 米一层、每 3.6 米一开间，每八格一道大缝（和巨人一样的尺度）。圆的地方改按角度分格
    vec3 q = vL/vec3(3.6, 4.2, 3.6), an = abs(vNl);
    float wx = 1. - smoothstep(.7, .95, an.x), wy = 1. - smoothstep(.7, .95, an.y), wz = 1. - smoothstep(.7, .95, an.z);
    float rl = length(vL.xz), nl = length(vNl.xz);
    float rnd = (rl > 60. && nl > .2) ? 1. - smoothstep(.03, .14, abs(vL.x*vNl.z - vL.z*vNl.x)/(rl*nl)) : 0.;
    float A = atan(vL.z, vL.x)/6.2831853;
    float fl = gline(q.y, .035)*wy, bx = max(gline(q.x, .022)*wx, gline(q.z, .022)*wz)*(1. - rnd);
    float big = max(gline(q.y/8., .011)*wy, max(gline(q.x/8., .009)*wx, gline(q.z/8., .009)*wz)*(1. - rnd));
    float seamA = rnd*max(gline(A*24., .5/max(rl*.2618, 1.)), .45*gline(A*96., .2/max(rl*.06545, 1.)));
    float groove = max(max(fl*.5, bx*.3), max(big, seamA));
    alb *= max(0., 1. - .62*groove*uSeamK*ks);
    float pid = h11(dot(floor(q/8.) + vec3(floor(A*24.)*rnd*7., 0., 0.), vec3(1., 57., 113.)));
    alb *= 1. + (pid - .5)*.1*uSeamK*ks;
    if (k == 1) alb *= 1. + (vn2(vec2(A*700.*rnd + (vL.x + vL.z)*.25*(1. - rnd), vL.y*.012)) - .5)*.1;   // 拉丝
    // 光：和巨人同一盏主光（有投影），暗面是夜空的一点余光；金属映出地平线
    float open = 1. - .82*uIn;
    float sh = mix(1., shade(), uShadowK);
    float NL_ = max(dot(N, uKey), 0.);
    vec3 keyC = vec3(.5,.56,.54)*uKeyK*open, F0 = mix(vec3(.04), alb, metal), dif = alb*(1. - metal*.8);
    vec3 H = normalize(uKey + V); float NH = max(dot(N, H), 0.), VH = max(dot(V, H), 0.), a2 = rough*rough*rough*rough, dd = NH*NH*(a2 - 1.) + 1.;
    vec3 F = F0 + (1. - F0)*pow(1. - VH, 5.);
    vec3 col = (dif*pow(NL_, 1.2)*3. + F*min(a2/(3.14159*dd*dd)*.25, 5.)*NL_)*keyC*sh*mix(.5, 1., aoF);
    col += dif*vec3(.03,.045,.046)*(.3 + .7*(N.y*.5 + .5))*ao*uAmbK*open*3.2;
    vec3 R = reflect(-V, N);
    vec3 env = vec3(.03,.045,.045)*(.3 + 1.7*exp(-abs(R.y)*3.2)) + vec3(.5,.56,.54)*pow(max(dot(R, uKey), 0.), mix(48., 5., rough))*mix(.9, .12, rough)*sh;
    vec3 Fe = F0 + (max(vec3(1. - rough), F0) - F0)*pow(1. - max(dot(N, V), 0.), 5.);
    col += env*Fe*ao*uEnvK*open*mix(1., 2.4, metal);
    // 结构上的灯：洗在近处的面上，照不远
    for (int i = 0; i < NL; i++) {
      vec3 d = uLamp[i].xyz - vW; float r2 = dot(d, d), R2 = uLamp[i].w*uLamp[i].w, att = R2/(R2 + r2); att *= att;
      col += (dif + F0*.35)*uLampC[i]*att*(.25 + .75*max(dot(N, d*inversesqrt(max(r2, 1e-4))), 0.))*aoF*uLampK;
    }
    // 零星亮着的小窗（默认没有）
    vec3 cell = floor(q); float hsh = h11(dot(cell, vec3(1., 57., 113.)));
    float far = smoothstep(.25, .8, max(fwidth(q.y), max(fwidth(q.x), fwidth(q.z)))), litP = .03*uLitK*(k < 2 ? 1. : 0.);
    col += mix(vec3(.87,1.,.956)*step(1. - litP, hsh), vec3(.87,1.,.956)*litP, far)*1.1;
    col += JADE*pow(1. - max(dot(N, V), 0.), 3.4)*.15*uRimK*(.4 + .6*ao)*open;
    // 发光的线：待机时很暗；通电时自上而下一节节亮起来
    if (k == 5) {
      float edge = uTop*(1. - uPower*1.06) + 60.;
      float on = smoothstep(edge - 70., edge + 70., vW.y), front = exp(-abs(vW.y - edge)/90.)*step(.001, uPower)*step(uPower, .999);
      col = mix(JADE, vec3(.9,1.,.96), .35)*uLineK*(.07*uStandby + on*.6 + front*1.1);
    }
    // 远处沉进夜色里
    vec3 v = vW - cameraPosition; float dist = length(v);
    float tau = dist*.00007*uHazeK*(.3 + density(cameraPosition.y, v.y, .0012));
    col = mix(col, fogCol(v/dist)*3.2, 1. - exp(-tau));
    col *= uFade;
    if (any(isnan(col)) || any(isinf(col))) col = vec3(0.);
    gl_FragColor = vec4(col, 1.);
  }`;

const GLASS_FS = /* glsl */ `
  uniform vec3 uKey, uSkyHor, uSkyGlow; uniform float uPower, uFade; varying vec3 vW, vN;
  void main(){ vec3 V = normalize(cameraPosition - vW), N = normalize(vN); float F = .04 + .96*pow(1. - abs(dot(N, V)), 5.); vec3 R = reflect(-V, N);
    vec3 env = (uSkyHor + uSkyGlow)*1.4*exp(-abs(R.y)*4.) + vec3(.9,1.,.95)*pow(max(dot(R, uKey), 0.), 80.)*.6;
    float a = clamp(.2 + F*.6, 0., .95);
    gl_FragColor = vec4((env*F + vec3(.35,.8,.66)*.02*uPower)*uFade, a*uFade); }`;

// 地面上的光：灯池、仪器脚下的平面图线。只加光（地面本来就是黑的）
const FLOOR_FS = /* glsl */ `
  uniform vec4 uLamp[NL]; uniform vec3 uLampC[NL]; uniform float uLampK, uPlanK, uFade, uPower; varying vec3 vL, vW;
  float gline(float c, float hw){ float w = max(fwidth(c), 1e-5), d = abs(fract(c + .5) - .5); return clamp((min(d + .5*w, hw) - max(d - .5*w, -hw))/w, 0., 1.); }
  void main(){
    vec3 col = vec3(0.); float r = length(vL.xz), A = atan(vL.z, vL.x)/6.2831853;
    for (int i = 0; i < NL; i++) { vec3 d = uLamp[i].xyz - vW; float r2 = dot(d, d), R2 = uLamp[i].w*uLamp[i].w, att = R2/(R2 + r2*3.)*smoothstep(3300., 2400., r); col += vec3(.05,.055,.055)*uLampC[i]*att*att*max(d.y, 0.)*inversesqrt(max(r2, 1.))*uLampK; }
    // 平面图：以镜柱为圆心的同心圆和放射线，像一张还没擦掉的放样图
    float plan = max(gline(r/360., 2.2/360.), gline(A*48., 2.2/max(r*.1309, 1.))*step(1150., r));
    plan *= smoothstep(3300., 1900., r)*(.45 + .55*step(.5, fract(floor(r/360.)*.5)));   // 到不了巨人脚下：那里不要地面上的线
    col += vec3(.56,1.,.82)*plan*.045*uPlanK;
    gl_FragColor = vec4(col*uFade, 1.);
  }`;

export function makeObserver(model, { renderer, city, shared, anchor, low = false }) {
  const { geos, meta } = model, M = meta;
  const group = new THREE.Group(); group.position.copy(anchor); group.visible = false;
  const toWorld = (v) => v.clone().add(anchor);

  // ---------- 投影：一张从主光方向拍的深度图（部件动了才重拍） ----------
  const SH = low ? 2048 : 4096, depthTex = new THREE.DepthTexture(SH, SH, THREE.UnsignedIntType);
  depthTex.compareFunction = THREE.LessEqualCompare; depthTex.magFilter = depthTex.minFilter = THREE.LinearFilter;
  const shadowRT = new THREE.WebGLRenderTarget(SH, SH, { depthTexture: depthTex, depthBuffer: true });
  const shadowCam = new THREE.OrthographicCamera(-4500, 4500, 4500, -4500, 200, 14000); shadowCam.layers.set(0); shadowCam.layers.enable(2);
  const shadowScene = new THREE.Scene(); shadowScene.overrideMaterial = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
  shadowScene.children.push(group);   // 不改它的父节点：只是让这个场景也画它
  shadowScene.matrixWorldAutoUpdate = false;
  const shadowM = new THREE.Matrix4();
  function aimShadow() {
    const c = toWorld(new THREE.Vector3(-350, 2200, 950));
    shadowCam.position.copy(c).addScaledVector(shared.uKey.value, 7000); shadowCam.up.set(0, 1, 0); shadowCam.lookAt(c); shadowCam.updateMatrixWorld(); shadowCam.updateProjectionMatrix();
    shadowM.set(.5, 0, 0, .5, 0, .5, 0, .5, 0, 0, .5, .5, 0, 0, 0, 1).multiply(shadowCam.projectionMatrix).multiply(shadowCam.matrixWorldInverse);
  }

  // ---------- 材质 ----------
  const lamps = [   // 位置（局部）、照多远、颜色、亮度由谁决定
    { p: [0, 640, 0], r: 520, c: [.7, 1, .9], k: 'power' },          // 物镜下面，照着切片
    { p: [1320, 240, -760], r: 1000, c: [.85, .95, 1], k: 1 },       // 镜臂两侧，从基座往上洗
    { p: [1320, 240, 760], r: 1000, c: [.85, .95, 1], k: 1 },
    { p: [-640, 900, -640], r: 760, c: [.8, 1, .93], k: 1 },         // 样品舱顶上，洗着物镜
    { p: [-2300, 300, 0], r: 520, c: [.8, 1, .92], k: 'dock' },      // 栈桥尽头，等着接片
    { p: [M.screen.c[0] + M.screen.n[0] * 500, 260, M.screen.c[2] + M.screen.n[2] * 500], r: 800, c: [.8, .95, 1], k: 1 },   // 屏幕脚下
  ];
  const U = { ...city.uniforms,
    uKey: shared.uKey, uShadow: { value: depthTex }, uShadowM: { value: shadowM }, uShadowK: { value: 1 }, uShTexel: { value: 1 / SH },
    uKeyK: { value: 1 }, uAmbK: { value: 1 }, uEnvK: { value: 1 }, uSeamK: { value: 1 }, uLitK: { value: 0 }, uLineK: { value: 1 }, uLampK: { value: 1 }, uHazeK: { value: 1 }, uRimK: { value: 1 }, uAOk: { value: 1 },
    uPower: { value: 0 }, uTop: { value: M.top }, uStandby: { value: 1 }, uFade: { value: 1 }, uPlanK: { value: 1 },
    uLamp: { value: lamps.map((l) => new THREE.Vector4(l.p[0] + anchor.x, l.p[1] + anchor.y, l.p[2] + anchor.z, l.r)) }, uLampC: { value: lamps.map(() => new THREE.Vector3()) } };
  const inU = { value: 0 };   // 载物台那一家子进了样品舱几成（舱里暗）
  const solid = (uIn) => new THREE.ShaderMaterial({ vertexShader: OBS_VS, fragmentShader: OBS_FS, defines: { NL }, uniforms: { ...U, uIn } });
  const matOut = solid({ value: 0 }), matIn = solid(inU);
  const part = (name, mat = matOut) => { const m = new THREE.Mesh(geos[name], mat); m.frustumCulled = false; return m; };

  const fixed = part('static'); group.add(fixed);
  const glass = new THREE.Mesh(geos.glass, new THREE.ShaderMaterial({ vertexShader: 'varying vec3 vW, vN; void main(){ vec4 w = modelMatrix*vec4(position, 1.); vW = w.xyz; vN = normalize(mat3(modelMatrix)*normal); gl_Position = projectionMatrix*viewMatrix*w; }', fragmentShader: GLASS_FS,
    uniforms: { uKey: shared.uKey, uSkyHor: U.uSkyHor, uSkyGlow: U.uSkyGlow, uPower: U.uPower, uFade: U.uFade }, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor }));
  glass.renderOrder = 8; glass.layers.set(1); group.add(glass);
  const gate = part('gate'); group.add(gate);
  // 载物台：小车（沿 x）→ 台面（升降）→ 片夹（绕 x 轴翻转）→ 压条、挡块
  const car = new THREE.Group(), lift = new THREE.Group(), cradle = new THREE.Group(); group.add(car); car.add(part('carriage', matIn), lift);
  lift.add(part('stage', matIn), cradle); cradle.position.set(0, M.pivot.y, M.pivot.z);
  const inCradle = (name) => { const m = part(name, matIn); const g = new THREE.Group(); m.position.set(0, -M.pivot.y, -M.pivot.z); g.add(m); cradle.add(g); return g; };
  inCradle('cradle'); const latch = inCradle('latch'), clip = inCradle('clip');
  const wheels = ['wheelN', 'wheelS'].map((n) => { const g = new THREE.Group(), m = part(n); g.position.set(M.wheel.x, M.wheel.y, 0); m.position.set(-M.wheel.x, -M.wheel.y, 0); g.add(m); group.add(g); return g; });

  // 地面上的光
  const floorGeo = new THREE.PlaneGeometry(15000, 15000); floorGeo.rotateX(-Math.PI / 2);
  const floor = new THREE.Mesh(floorGeo, new THREE.ShaderMaterial({ defines: { NL }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uLamp: U.uLamp, uLampC: U.uLampC, uLampK: U.uLampK, uPlanK: U.uPlanK, uFade: U.uFade, uPower: U.uPower },
    vertexShader: 'varying vec3 vL, vW; void main(){ vL = position; vec4 w = modelMatrix*vec4(position, 1.); vW = w.xyz; gl_Position = projectionMatrix*viewMatrix*w; }', fragmentShader: FLOOR_FS }));
  floor.position.y = 1.2; floor.renderOrder = 5; floor.layers.set(1); floor.frustumCulled = false; group.add(floor);

  // 电子束：从极靴尖到切片上的一道线，来回扫
  const slideTop = M.pivot.y - M.slide.off + 20;                      // 放平以后切片朝上的那一面（台面升起之前）
  const beamU = { uA: { value: 0 }, uFade: U.uFade };
  const beamMat = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, uniforms: beamU,
    vertexShader: 'attribute float aK; varying float vK; void main(){ vK = aK; gl_Position = projectionMatrix*modelViewMatrix*vec4(position, 1.); }',
    fragmentShader: 'uniform float uA, uFade; varying float vK; void main(){ gl_FragColor = vec4(vec3(.56,1.,.82)*uA*uFade*mix(.07, 1.6, vK*vK*vK), 1.); }' });
  const beamGeo = new THREE.BufferGeometry(), beamP = new Float32Array(21);
  beamGeo.setAttribute('position', new THREE.BufferAttribute(beamP, 3)); beamGeo.setAttribute('aK', new THREE.BufferAttribute(new Float32Array([0, .5, .5, 1, 1, 1, 1]), 1));
  beamGeo.setIndex([0, 1, 2, 3, 4, 5, 4, 6, 5]);   // 一个扇面，加上落在切片上的那一道
  const beam = new THREE.Mesh(beamGeo, beamMat); beam.frustumCulled = false; beam.renderOrder = 9; beam.layers.set(1); beam.visible = false; group.add(beam);

  // 切片在路上时，地面上跟着它的一对导引线
  const TRK = 96, trackGeo = new THREE.BufferGeometry(), trackP = new Float32Array(TRK * 4 * 3), trackT = new Float32Array(TRK * 4), trackI = [];
  for (let i = 0; i < TRK - 1; i++) for (const o of [0, 2]) { const a = i * 4 + o; trackI.push(a, a + 1, a + 4, a + 1, a + 5, a + 4); }
  for (let i = 0; i < TRK; i++) for (let j = 0; j < 4; j++) trackT[i * 4 + j] = i / (TRK - 1);
  trackGeo.setAttribute('position', new THREE.BufferAttribute(trackP, 3)); trackGeo.setAttribute('aT', new THREE.BufferAttribute(trackT, 1)); trackGeo.setIndex(trackI);
  const trackU = { uHead: { value: 0 }, uA: { value: 0 }, uFade: U.uFade };
  const track = new THREE.Mesh(trackGeo, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: trackU,
    vertexShader: 'attribute float aT; varying float vT; void main(){ vT = aT; gl_Position = projectionMatrix*viewMatrix*vec4(position, 1.); }',
    fragmentShader: 'uniform float uHead, uA, uFade; varying float vT; void main(){ float d = vT - uHead; float a = d < 0. ? .16*exp(d*5.) : exp(-d*26.)*.5; a += exp(-abs(d)*60.)*.9; gl_FragColor = vec4(vec3(.56,1.,.82)*a*uA*uFade, 1.); }' }));
  track.frustumCulled = false; track.renderOrder = 5; track.layers.set(1); track.visible = false;   // 世界坐标：不放进 group

  // 切片的替身：只进深度图，让切片在台面上有影子
  const proxy = new THREE.Mesh(new THREE.BoxGeometry(M.slide.size, M.slide.size, 38), new THREE.MeshBasicMaterial()); proxy.layers.set(2); proxy.matrixAutoUpdate = false; proxy.frustumCulled = false; proxy.visible = false;
  shadowScene.children.push(proxy);

  // 显示屏
  const screen = makeScreen(renderer, { meta: M, sky: U, key: shared.uKey, low });
  group.add(screen.mesh);

  // ---------- 切片的路 ----------
  // 停靠位：切片竖着立在片夹里，下沿的中点在这里（载物台开到栈桥尽头时）
  const dock = toWorld(new THREE.Vector3(-M.travel, M.pivot.y + M.slide.up, M.pivot.z + M.slide.off));
  const pivotW = toWorld(new THREE.Vector3(-M.travel, M.pivot.y, M.pivot.z));
  const start = new THREE.Vector3(), c1 = new THREE.Vector3(), c2 = new THREE.Vector3(), bez = new THREE.Vector3(), W = new THREE.Matrix4(), m1 = new THREE.Matrix4(), m2 = new THREE.Matrix4();
  const at = (t, out) => { const s = 1 - t; return out.set(0, 0, 0).addScaledVector(start, s * s * s).addScaledVector(c1, 3 * s * s * t).addScaledVector(c2, 3 * s * t * t).addScaledVector(dock, t * t * t); };
  // b0：切片被抽出来看的那个位置上，它下沿中点的世界坐标
  function route(b0) {
    start.copy(b0); const dx = dock.x - b0.x;
    c1.copy(b0).add(new THREE.Vector3(dx * .42, 0, 0)); c2.copy(dock).add(new THREE.Vector3(-dx * .34, 0, 0));   // 出发和进槽都只沿 x 走：不蹭旁边的片，也不蹭片夹
    const p = new THREE.Vector3(), q = new THREE.Vector3();
    for (let i = 0; i < TRK; i++) {
      at(i / (TRK - 1), p); at(Math.min(1, i / (TRK - 1) + .01), q); q.sub(p).setY(0).normalize(); const nx = -q.z, nz = q.x;
      [[-34, -27], [27, 34]].forEach(([a, b], j) => { trackP.set([p.x + nx * a, 1.6, p.z + nz * a, p.x + nx * b, 1.6, p.z + nz * b], (i * 4 + j * 2) * 3); });
    }
    trackGeo.attributes.position.needsUpdate = true;
  }
  // 这一刻切片的刚体运动（世界坐标），相对于它被抽出来看的那个位置
  function motion(p) {
    if (p.fly < 1) { at(p.fly, bez); return W.makeTranslation(bez.x - start.x, bez.y - start.y, bez.z - start.z); }
    W.makeTranslation(dock.x - start.x, dock.y - start.y, dock.z - start.z);
    m1.makeTranslation(pivotW.x, pivotW.y, pivotW.z).multiply(m2.makeRotationX(p.tilt)).multiply(m2.makeTranslation(-pivotW.x, -pivotW.y, -pivotW.z));
    W.premultiply(m1).premultiply(m2.makeTranslation(M.travel * (1 - p.carriage), M.lift * p.lift, 0));
    return W;
  }

  let shadowDirty = true, lastKey = '', dockK = 0;
  const api = {
    group, track, screen, meta: M, anchor, uniforms: U,
    route, motion,
    // o → 整台机器的样子
    apply(o, time, expo) {
      const p = pose(o);
      car.position.x = -M.travel * p.carriage; lift.position.y = M.lift * p.lift; cradle.rotation.x = p.tilt;
      gate.position.y = M.chamber.gateRise * p.gate;
      latch.position.y = 96 * (1 - p.latch); clip.position.z = -92 * (1 - p.clip);
      wheels.forEach((w, i) => { w.rotation.z = (i ? 1 : -1) * (p.lift * 2.4 + p.carriage * .0); });
      inU.value = p.inside * (1 - p.carriage);
      U.uPower.value = p.power; dockK = p.carriage;
      lamps.forEach((l, i) => U.uLampC.value[i].fromArray(l.c).multiplyScalar(l.k === 'power' ? .15 + 1.6 * p.power : l.k === 'dock' ? .25 + 1.2 * p.carriage : l.k));
      // 电子束
      const on = p.scan > 0 && p.scan < 1; beam.visible = on;
      if (on) {
        const s = p.scan < .3 ? p.scan / .3 : (p.scan - .3) / .7, y = slideTop + M.lift * p.lift + 1.5, z = 330 - 660 * s, h = M.slide.size / 2 - 8;
        beamP.set([0, M.chamber.pole, 0, -h, y, z, h, y, z, -h, y, z - 3, h, y, z - 3, -h, y, z + 3, h, y, z + 3]); beamGeo.attributes.position.needsUpdate = true;
        beamU.uA.value = Math.min(1, p.scan * 30, (1 - p.scan) * 30);
      }
      track.visible = o > 0 && p.fly < 1; trackU.uHead.value = p.fly; trackU.uA.value = Math.min(1, o * 40) * (1 - clamp01((p.fly - .9) * 10));
      screen.set(p, time, expo);
      const key = [p.carriage, p.lift, p.tilt, p.gate, p.latch, p.clip, p.fly].map((v) => v.toFixed(4)).join();
      if (key !== lastKey) { lastKey = key; shadowDirty = true; }
      return p;
    },
    // 切片的替身跟着切片走（world.js 把切片的世界矩阵给过来）
    shadowOf(matrixWorld, show) { proxy.visible = show; if (show) { proxy.matrix.copy(matrixWorld); proxy.matrixWorld.copy(matrixWorld); shadowDirty = true; } },
    // 每一帧：需要的话重拍深度图，画屏幕的内容
    render() {
      if (!group.visible) return;
      if (shadowDirty) {
        shadowDirty = false; group.updateMatrixWorld(true);
        const prev = renderer.getRenderTarget(); renderer.setRenderTarget(shadowRT); renderer.clear(); renderer.render(shadowScene, shadowCam); renderer.setRenderTarget(prev);
      }
      screen.render();
    },
    retune(t) {
      U.uKeyK.value = t.obsKey; U.uAmbK.value = t.obsAmb; U.uEnvK.value = t.obsEnv; U.uSeamK.value = t.obsSeam; U.uLitK.value = t.obsLit; U.uLineK.value = t.obsLine; U.uLampK.value = t.obsLamp;
      U.uHazeK.value = t.obsHaze; U.uRimK.value = t.obsRim; U.uAOk.value = t.obsAO; U.uShadowK.value = t.obsShadow; U.uPlanK.value = t.obsPlan;
      screen.uniforms.uBright.value = t.screenBright; screen.uniforms.uGlass.value = t.screenGlass; screen.uniforms.uStandby.value = t.screenStandby; screen.micro.uMarks.value = t.screenMarks;
      aimShadow(); shadowDirty = true;
    },
    // 屏幕上页面的四个角（世界坐标），和从镜头看过去有没有被仪器挡住
    corners() { return screen.corners().map(toWorld); },
    // 镜头到屏幕之间有没有东西：几个简单的体块（样品舱、物镜、镜柱、镜臂）就够判断
    blocked(eye, pts) {
      const e = eye.clone().sub(anchor), hit = (p, r, y1, cx = 0, cz = 0) => {
        const dx = p.x - e.x, dz = p.z - e.z, a = dx * dx + dz * dz; if (a < 1e-6) return false;
        const fx = e.x - cx, fz = e.z - cz, b = 2 * (fx * dx + fz * dz), c = fx * fx + fz * fz - r * r, disc = b * b - 4 * a * c; if (disc < 0) return false;
        const s = Math.sqrt(disc); let t0 = (-b - s) / (2 * a), t1 = (-b + s) / (2 * a); t0 = Math.max(0, t0); t1 = Math.min(1, t1); if (t0 > t1) return false;
        return Math.min(e.y + (p.y - e.y) * t0, e.y + (p.y - e.y) * t1) < y1;
      };
      return pts.some((w) => { const p = w.clone().sub(anchor); return hit(p, 980, 980) || hit(p, 740, 1400) || hit(p, 520, M.top) || hit(p, 620, 3900, 1280, 0); });
    },
    get dock() { return dockK; },
    dispose() { shadowRT.dispose(); depthTex.dispose(); screen.dispose(); },
  };
  api.retune({ obsKey: 1, obsAmb: 1, obsEnv: 1, obsSeam: 1, obsLit: 0, obsLine: 1, obsLamp: 1, obsHaze: 1, obsRim: 1, obsAO: 1, obsShadow: 1, obsPlan: 1, screenBright: 1, screenGlass: 1, screenStandby: 1, screenMarks: 1 });
  return api;
}

// 镜头：观察这一段的关键帧（显微镜的局部坐标）。[拍, 位置, 看向, 视野角]。第 0 拍接的是抽出切片时的镜头，由 world.js 填
export const CAMS = [
  [1.25, [-3350, 300, -1750], [-2250, 520, -260], 33],     // 切片离开人体，镜头向左摇跟着它：栈桥尽头的载物台、样品舱的一角先进画面
  [2.6, [-3050, 180, -900], [-1500, 1000, -200], 44],      // 贴着栈桥仰看：切片滑向片夹，镜柱从头顶伸出画面
  [3.55, [-1900, 380, -1700], [-1700, 760, -380], 36],     // 夹住：正对这一片的剖面
  [4.7, [-2100, 1300, -1100], [-1700, 460, -20], 36],      // 放平：从上面看，它躺在载物台上
  [5.95, [-6200, 700, -3400], [-500, 2300, 900], 42],      // 退回样品舱的同时镜头拉远：整台仪器的轮廓，右下角是留在原地的其余切片
  [7.25, [-4800, 900, -1700], [-600, 1500, 1500], 40],     // 观察：仪器在左，屏幕在右
];
