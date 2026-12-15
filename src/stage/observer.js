// THE OBSERVER · Y 向上，X 从切片指向偏心承重臂，Z 指向嵌在承重墙里的观察窗。
// 机架、测量机构与轨道共用 build_observer.py 的原点，切片沿用人物自身的网格。
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { GLSL_NOISE, GLSL_WORLD } from './citymat.js';
import { pose, clamp01 } from '../observer/sequence.js';
import { makeScreen } from './observer-screen.js';

const NL = 6;   // 局部工作灯

// 读入模型：每个部件合成一份几何（position、normal、aAO、aKind）
export async function loadObserver(base) {
  const [gltf, meta] = await Promise.all([new GLTFLoader().loadAsync(base + 'observer.glb'), fetch(base + 'observer.json').then((r) => r.json())]);
  const parts = Object.keys(meta.tris), kinds = new Map(meta.kinds.map((name, i) => [name, i]));
  const lists = {}; gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    const name = parts.includes(o.parent?.name) ? o.parent.name : parts.find((p) => o.name === p) || parts.find((p) => o.name.startsWith(p));
    if (!name) return;
    (lists[name] ||= []).push({ g: o.geometry, kind: kinds.get(o.material?.name) ?? 0, m: o.matrixWorld });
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
  for (const name of parts) {
    if (geos[name]?.index.count !== meta.tris[name] * 3) throw new Error('Observer mesh mismatch: ' + name);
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
  uniform vec3 uDatum, uKey; uniform sampler2DShadow uShadow; uniform float uShadowK, uShTexel;
  uniform float uWear, uCopper, uKeyK, uAmbK, uEnvK, uSeamK, uLitK, uLineK, uLampK, uHazeK, uRimK, uAOk, uPower, uTop, uIn, uStandby, uFade;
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
    vec3 alb = vec3(.075,.084,.098); float rough = .48, metal = .41, ks = 1.;
    if (k == 1) { alb = vec3(.34,.368,.401); rough = .33; metal = .84; ks = .7; }
    else if (k == 2) { alb = vec3(.58,.629,.664); rough = .19; metal = 1.; ks = .15; }
    else if (k == 3) { alb = vec3(.012,.013,.017); rough = .4; ks = .35; }
    else if (k == 4) { alb = vec3(.54,.236,.115); rough = .34; metal = .85; ks = 0.; }
    else if (k == 7) { alb = vec3(.57,.545,.487); rough = .3; metal = .155; ks = .2; }
    else if (k == 5) { alb = vec3(.01); ks = 0.; }
    else if (k == 9) { alb = vec3(.62,.157,.042); rough = .52; metal = .19; }
    else if (k == 10) { alb = vec3(.116,.125,.135); rough = .91; metal = 0.; }
    if (k == 4 || k == 9) alb = max(vec3(0.), mix(vec3(dot(alb,vec3(.25,.65,.1))), alb, uCopper));
    alb *= 1. + (vC.b - .5)*.42;
    // 壳上的线：每 4.2 米一层、每 3.6 米一开间，每八格一道大缝（和巨人一样的尺度）。圆的地方改按角度分格
    vec3 q = vL/vec3(3.6, 4.2, 3.6), an = abs(vNl);
    float wx = 1. - smoothstep(.7, .95, an.x), wy = 1. - smoothstep(.7, .95, an.y), wz = 1. - smoothstep(.7, .95, an.z);
    float rl = length(vL.xz), nl = length(vNl.xz);
    float rnd = (rl > 60. && nl > .2) ? 1. - smoothstep(.03, .14, abs(vL.x*vNl.z - vL.z*vNl.x)/(rl*nl)) : 0.;
    float A = rl > .001 ? atan(vL.z, vL.x)/6.2831853 : 0.;
    float fl = gline(q.y, .035)*wy, bx = max(gline(q.x, .022)*wx, gline(q.z, .022)*wz)*(1. - rnd);
    float big = max(gline(q.y/8., .011)*wy, max(gline(q.x/8., .009)*wx, gline(q.z/8., .009)*wz)*(1. - rnd));
    float seamA = rnd*max(gline(A*24., .5/max(rl*.2618, 1.)), .45*gline(A*96., .2/max(rl*.06545, 1.)));
    float groove = max(max(fl*.5, bx*.3), max(big, seamA));
    alb *= max(0., 1. - .62*groove*uSeamK*ks);
    float pid = h11(dot(floor(q/8.) + vec3(floor(A*24.)*rnd*7., 0., 0.), vec3(1., 57., 113.)));
    alb *= 1. + (pid - .5)*.1*uSeamK*ks;
    // 在绑定姿态采样，纹理跟着机械走。浇筑面保留纵向雨痕，精车面只留下很细的拉丝。
    vec2 uv = vec2(vL.x - vL.z, vL.y + vL.z*an.y);
    float wear = vn2(uv*vec2(.04,.0035))*.55 + vn2(uv*.013)*.45 - .5;
    float brush = (vn2(uv*vec2(.022,.94))-.5)*(1.-smoothstep(.4,3.,fwidth(uv.y)));
    float mottling = vn3(vL*.137) - .5;
    float stain = k == 10 ? 1. : k == 0 ? .65 : .33;
    alb *= max(.05, 1. + uWear*(stain*(wear*.96 + mottling*.28) + metal*brush*.32));
    rough = clamp(rough + uWear*(.16*wear + .11*brush + .056*mottling),.14,.99);
    if (k == 10) {
      vec2 slab = uv/vec2(116.,64.);
      vec2 d = abs(fract(slab)-.5);
      float holes = (1.-smoothstep(.016,.027+fwidth(slab.y),length(d-.385)))*(1.-smoothstep(.022,.095,fwidth(slab.y)));
      alb *= 1.-(.58*max(gline(slab.x,.006),gline(slab.y,.009)) + .48*holes)*uSeamK;
    }
    // 光：和巨人同一盏主光（有投影），暗面是夜空的一点余光；金属映出地平线
    float open = 1. - .82*uIn;
    float sh = mix(1., shade(), uShadowK);
    float NL_ = max(dot(N, uKey), 0.);
    vec3 keyC = vec3(.515,.545,.608)*uKeyK*open, F0 = mix(vec3(.04), alb, metal), dif = alb*(1. - metal*.8);
    vec3 H = normalize(uKey + V); float NH = max(dot(N, H), 0.), VH = max(dot(V, H), 0.), a2 = rough*rough*rough*rough, dd = NH*NH*(a2 - 1.) + 1.;
    vec3 F = F0 + (1. - F0)*pow(1. - VH, 5.);
    vec3 col = (dif*pow(NL_, 1.2)*3. + F*min(a2/(3.14159*dd*dd)*.25, 5.)*NL_)*keyC*sh*mix(.5, 1., aoF);
    col += dif*vec3(.024,.033,.052)*(.3 + .7*(N.y*.5 + .5))*ao*uAmbK*open*3.2;
    vec3 R = reflect(-V, N);
    vec3 env = vec3(.03,.045,.045)*(.3 + 1.7*exp(-abs(R.y)*3.2)) + vec3(.5,.56,.54)*pow(max(dot(R, uKey), 0.), mix(48., 5., rough))*mix(.9, .12, rough)*sh;
    // 用狭长的天窗和两列检修灯建立反射方向，宽度跟着表面粗糙度变化。
    vec3 roomR = R + (vW - uDatum)*.000118;
    float strip = abs(roomR.x + roomR.y*.36 - .24);
    float loft = exp(-strip*mix(44.,7.,rough)) * smoothstep(-.15,.67,roomR.y);
    float shelf = exp(-abs(roomR.y-.38)*mix(56.,8.,rough));
    float rail = exp(-abs(roomR.y+.39)*mix(81.,16.,rough));
    env *= .32;
    env += vec3(.79,.87,1.)*(loft*.79 + shelf*.38 + .05*smoothstep(.01,1.,roomR.y))*(1.-rough);
    env += vec3(.86,.72,.54)*rail*.21*(1.-rough);
    vec3 Fe = F0 + (max(vec3(1. - rough), F0) - F0)*pow(1. - max(dot(N, V), 0.), 5.);
    col += env*Fe*ao*uEnvK*open*mix(.87, 1.68, metal);
    // 结构上的灯：洗在近处的面上，照不远
    for (int i = 0; i < NL; i++) {
      vec3 d = uLamp[i].xyz - vW; float r2 = dot(d, d), R2 = uLamp[i].w*uLamp[i].w, att = R2/(R2 + r2); att *= att;
      col += (dif + F0*.16)*uLampC[i]*att*(.25 + .75*max(dot(N, d*inversesqrt(max(r2, 1e-4))), 0.))*aoF*uLampK;
    }
    // 零星亮着的小窗（默认没有）
    vec3 cell = floor(q); float hsh = h11(dot(cell, vec3(1., 57., 113.)));
    float far = smoothstep(.25, .8, max(fwidth(q.y), max(fwidth(q.x), fwidth(q.z)))), litP = .03*uLitK*(k < 2 ? 1. : 0.);
    col += mix(vec3(.87,1.,.956)*step(1. - litP, hsh), vec3(.87,1.,.956)*litP, far)*1.1;
    col += JADE*pow(1. - clamp(dot(N, V), 0., 1.), 3.4)*.071*uRimK*(.4 + .6*ao)*open;
    // 发光的线：待机时很暗；通电时自上而下一节节亮起来
    if (k == 5) {
      float edge = uTop*(1. - uPower*1.06) + 60.;
      float on = smoothstep(edge - 70., edge + 70., vW.y), front = exp(-abs(vW.y - edge)/90.)*step(.001, uPower)*step(uPower, .999);
      col = mix(JADE, vec3(.9,1.,.96), .35)*uLineK*(.07*uStandby + on*.6 + front*1.1);
    }
    if (k == 8) col = vec3(1.,.81,.57)*uLampK*1.54;
    // 漫射井光。按实际光程计算灰尘散射，斜向天窗让远处的立柱和近处的轮廓分开。
    vec3 v = vW - cameraPosition; float dist = length(v);
    float tau = dist*.000135*uHazeK*(.51 + .33*density(cameraPosition.y,v.y,.00074));
    float slot = dot(vW-uDatum, vec3(1.,-.42,.16));
    float path = dot(v,vec3(1.,-.42,.16));
    float offset = slot - path*.45;
    float fill = exp(-abs(offset-690.)/1190.) * smoothstep(0.,2900.,vW.y);
    vec3 air = vec3(.018,.025,.035) + vec3(.081,.108,.146)*fill;
    // 降低屏墙受光，让近处的物镜保持清晰。
    float remote = smoothstep(1850.,2980.,vW.z-uDatum.z);
    col *= 1.-remote*(k==8 ? .16 : .53);
    col = mix(col,air,1. - exp(-tau));
    col += vec3(.028,.04,.047)*exp(-abs(vW.y)/351.)*(1.-exp(-dist*.00032))*uHazeK;
    if (any(isnan(col)) || any(isinf(col))) col = vec3(0.);
    gl_FragColor = vec4(col, uFade);   // 刚出现时从背景里化出来（下面的 dissolve）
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
    vec3 col = vec3(.008,.011,.015); float r = length(vL.xz), A = atan(vL.z, vL.x)/6.2831853;
    for (int i = 0; i < NL; i++) { vec3 d = uLamp[i].xyz - vW; float r2 = dot(d, d), R2 = uLamp[i].w*uLamp[i].w, att = R2/(R2 + r2*3.)*(1.-smoothstep(2400.,3300.,r)); col += vec3(.05,.055,.055)*uLampC[i]*att*att*max(d.y, 0.)*inversesqrt(max(r2, 1.))*uLampK; }
    // 平面图：以镜柱为圆心的同心圆和放射线，像一张还没擦掉的放样图
    float plan = max(gline(r/360., 2.2/360.), gline(A*48., 2.2/max(r*.1309, 1.))*step(1150., r));
    plan *= (1.-smoothstep(1900.,3300.,r))*(.45 + .55*step(.5, fract(floor(r/360.)*.5)));   // 到不了巨人脚下：那里不要地面上的线
    float plates = max(gline(vL.x/184.,.004),gline(vL.z/96.,.009));
    col = col * (1.-.79*plates) + vec3(.56,1.,.82)*plan*.018*uPlanK;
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
    { p: [-50, 730, -50], r: 424, c: [.62, .96, 1.], k: 'power' },          // 物镜下面，照着切片
    { p: [1310, 1980, -1390], r: 1210, c: [.55, .72, 1], k: .62 },       // 镜臂两侧，从基座往上洗
    { p: [-1180, 3300, 90], r: 1560, c: [.75, .85, 1], k: .64 },
    { p: [-510, 1180, -590], r: 630, c: [.83, .88, 1], k: .55 },         // 样品舱顶上，洗着物镜
    { p: [-1850, 790, -710], r: 536, c: [.76, .93, 1], k: 'dock' },      // 栈桥尽头，等着接片
    { p: [M.screen.c[0] + M.screen.n[0] * 500, 1800, M.screen.c[2] + M.screen.n[2] * 500], r: 1840, c: [.51, .76, .89], k: .52 },   // 屏幕脚下
  ];
  const U = { ...city.uniforms, uDatum: { value: anchor },
    uKey: shared.uKey, uShadow: { value: depthTex }, uShadowM: { value: shadowM }, uShadowK: { value: 1 }, uShTexel: { value: 1 / SH },
    uWear: { value: 1 }, uCopper: { value: 1 },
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
  const gateN = part('gateN'), gateS = part('gateS'), objective = part('objective'), left = part('shieldL'), right = part('shieldR');
  const east = part('probeE'), south = part('probeS');
  group.add(gateN, gateS, objective, left, right, east, south);
  // 载物台：小车（沿 x）→ 台面（升降）→ 片夹（绕 x 轴翻转）→ 压条、挡块
  const car = new THREE.Group(), lift = new THREE.Group(), cradle = new THREE.Group(); group.add(car); car.add(part('carriage', matIn), lift);
  lift.add(part('stage', matIn), cradle); cradle.position.set(0, M.pivot.y, M.pivot.z);
  const inCradle = (name) => { const m = part(name, matIn); const g = new THREE.Group(); m.position.set(0, -M.pivot.y, -M.pivot.z); g.add(m); cradle.add(g); return g; };
  inCradle('cradle'); const latch = inCradle('latch'), clip = inCradle('clip');
  const wheels = ['wheelN', 'wheelS'].map((n) => { const g = new THREE.Group(), m = part(n); g.position.set(M.wheel.x, M.wheel.y, 0); m.position.set(-M.wheel.x, -M.wheel.y, 0); g.add(m); group.add(g); return g; });

  // 井口漫射光，中心留暗。只出现在观察轨，避免在选片界面看见后方的设备。
  const vault = new THREE.Mesh(new THREE.SphereGeometry(12500, 32, 16), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, transparent: true, uniforms: { uFade: U.uFade, uHazeK: U.uHazeK },
    vertexShader: 'varying vec3 v; void main(){ v = position; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: `varying vec3 v; uniform float uFade,uHazeK;
      void main(){ vec3 d = normalize(v);
        float shaft = pow(max(0.,dot(d,normalize(vec3(.41,.88,.27)))), 5.);
        gl_FragColor=vec4(vec3(.043,.061,.086)*(.19+shaft*1.8)*uHazeK,uFade);
      }`,
  }));
  vault.renderOrder = 2; vault.layers.set(1); group.add(vault);

  // 地面上的光
  const floorGeo = new THREE.PlaneGeometry(15000, 15000); floorGeo.rotateX(-Math.PI / 2);
  const floor = new THREE.Mesh(floorGeo, new THREE.ShaderMaterial({ defines: { NL }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uLamp: U.uLamp, uLampC: U.uLampC, uLampK: U.uLampK, uPlanK: U.uPlanK, uFade: U.uFade, uPower: U.uPower },
    vertexShader: 'varying vec3 vL, vW; void main(){ vL = position; vec4 w = modelMatrix*vec4(position, 1.); vW = w.xyz; gl_Position = projectionMatrix*viewMatrix*w; }', fragmentShader: FLOOR_FS }));
  floor.position.y = 1.2; floor.renderOrder = 5; floor.layers.set(1); floor.frustumCulled = false; group.add(floor);

  // 电子束：从极靴尖到切片上的一道线，来回扫
  const slideTop = M.pivot.y - M.slide.off + 20;                      // 放平以后切片朝上的那一面（台面升起之前）
  const beamU = { uA: { value: 0 }, uFade: U.uFade, uField: { value: new THREE.Vector2(1,0) }, uBody: { value: null } };
  const beamMat = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, uniforms: beamU,
    vertexShader: 'attribute float aK; varying float vK; varying vec3 vP; void main(){ vP = position; vK = aK; gl_Position = projectionMatrix*modelViewMatrix*vec4(position, 1.); }',
    fragmentShader: /* glsl */ `
      uniform float uA, uFade; uniform vec2 uField; uniform sampler2D uBody; varying float vK; varying vec3 vP;
      void main(){
        float depth = min(vK,1.), x = vP.x/(max(depth,.01)*334.);
        float filament = .78 + .22*cos(95.*x);
        float envelope = .007 + .09*pow(depth,4.) + .12*exp(-depth*22.);
        float edge = 1. - smoothstep(.8,1.,abs(x));
        vec2 uv = vec2(-vP.x,vP.z-uField.y)/uField.x+.5;
        float tissue = texture2D(uBody,uv).r;
        // 小束斑掠过玻璃时，只有组织所在的区域会返亮。
        float energy = vK>1. ? 1.4*exp(-abs(vK-2.)*14.) + tissue*.56*exp(-abs(vK-2.)*3.) : envelope*filament;
        gl_FragColor=vec4(vec3(.56,1.,.91)*uA*uFade*energy*edge,1.);
      }` });
  const beamGeo = new THREE.BufferGeometry(), beamP = new Float32Array(21);
  beamGeo.setAttribute('position', new THREE.BufferAttribute(beamP, 3)); beamGeo.setAttribute('aK', new THREE.BufferAttribute(new Float32Array([0, 1, 1, 1.01, 1.01, 2.99, 2.99]), 1));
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
  const screen = makeScreen(renderer, { meta: M, sky: U, key: shared.uKey, low, fade: U.uFade });
  group.add(screen.mesh);

  // ---------- 化入 ----------
  // 不透明的构件刚出现时不能直接画：颜色再暗也会把身后的天光挡成一块黑，画面就一跳。
  // 化入的那一小段换成半透明的材质，先只写深度（替身），再画颜色，看不见构件里面叠着的面；化完换回不透明的。
  const solids = []; group.traverse((m) => { if (m.isMesh && !m.material.transparent) solids.push(m); });
  const variants = new Map(), ghosts = new Map();
  for (const m of solids) {
    if (!variants.has(m.material)) { const f = m.material.clone(); f.uniforms = m.material.uniforms; f.transparent = true; variants.set(m.material, f);
      // 替身必须用同一段顶点着色器：换一种写法，算出来的深度差在最后几位，两遍就在表面上抢来抢去，满墙闪。再往后让一点点，彻底分开
      ghosts.set(m.material, new THREE.ShaderMaterial({ vertexShader: m.material.vertexShader, fragmentShader: 'void main(){ gl_FragColor = vec4(0.); }', uniforms: m.material.uniforms, defines: m.material.defines,
        side: m.material.side, colorWrite: false, transparent: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 4 })); }
    const ghost = new THREE.Mesh(m.geometry, ghosts.get(m.material)); ghost.layers.set(1); ghost.renderOrder = 3; ghost.frustumCulled = false; ghost.visible = false; m.add(ghost);
    m.userData.look = { solid: m.material, soft: variants.get(m.material), ghost };
  }
  let soft = false;
  function dissolve(on) {
    if (on === soft) return; soft = on;
    for (const m of solids) { const { solid: a, soft: b, ghost } = m.userData.look; m.material = on ? b : a; m.renderOrder = on ? 4 : 0; ghost.visible = on; }
  }

  // ---------- 切片的路 ----------
  // 停靠位：切片竖着立在片夹里，下沿的中点在这里（载物台开到栈桥尽头时）
  const dock = toWorld(new THREE.Vector3(-M.travel, M.pivot.y + M.slide.up, M.pivot.z + M.slide.off));
  const pivotW = toWorld(new THREE.Vector3(-M.travel, M.pivot.y, M.pivot.z));
  const start = new THREE.Vector3(), bez = new THREE.Vector3(), W = new THREE.Matrix4(), m1 = new THREE.Matrix4(), m2 = new THREE.Matrix4();
  // 边缘两片与接片位相差近半公里。先脱离邻片，再爬升横移，最后一段完全沿槽平移。
  const at = (t, out) => {
    out.lerpVectors(start, dock, THREE.MathUtils.smootherstep(t, .055, .59));
    out.x = THREE.MathUtils.lerp(start.x, dock.x, t);
    return out;
  };
  function route(b0) {
    start.copy(b0);
    const p = new THREE.Vector3(), q = new THREE.Vector3();
    for (let i = 0; i < TRK; i++) {
      at(i / (TRK - 1), p); at(Math.min(1, i / (TRK - 1) + .01), q); q.sub(p).setY(0).normalize(); const nx = -q.z, nz = q.x;
      [[-34, -27], [27, 34]].forEach(([a, b], j) => { trackP.set([p.x + nx * a, 1.6, p.z + nz * a, p.x + nx * b, 1.6, p.z + nz * b], (i * 4 + j * 2) * 3); });
    }
    trackGeo.attributes.position.needsUpdate = true;
  }
  // 这一刻切片的刚体运动（世界坐标），相对于它被抽出来看的那个位置
  function motion(p) {
    if (p.fly < 1) {
      at(p.fly, bez);
      return W.makeTranslation(bez.x - start.x, bez.y - start.y, bez.z - start.z);
    }
    W.makeTranslation(dock.x - start.x, dock.y - start.y, dock.z - start.z);
    m1.makeTranslation(pivotW.x, pivotW.y, pivotW.z).multiply(m2.makeRotationX(p.tilt)).multiply(m2.makeTranslation(-pivotW.x, -pivotW.y, -pivotW.z));
    W.premultiply(m1).premultiply(m2.makeTranslation(M.travel * (1 - p.carriage), M.lift * p.lift, 0));
    return W;
  }

  let shadowDirty = true, lastKey = '', dockK = 0;
  // 可调行程只在导轨以内。绝对位置和最大行程由导出模型提供。
  let splay, rise, advance, stroke, beamGain, fadeIn = .12;
  const api = {
    group, track, screen, meta: M, anchor, uniforms: U,
    route, motion,
    setSection(texture, mask, size, cy, reverse) {
      screen.setSection(texture, mask, reverse);
      beamU.uBody.value = screen.micro.uMask.value;
      beamU.uField.value.set(size, M.pivot.z + M.slide.up + cy);
    },
    // o → 整台机器的样子
    apply(o, time, expo) {
      const p = pose(o);
      car.position.x = -M.travel * p.carriage; lift.position.y = M.lift * p.lift; cradle.rotation.x = p.tilt;
      gateS.position.z = M.chamber.gateTravel * p.gate;
      gateN.position.z = -gateS.position.z;
      const angle = M.chamber.incline;
      left.position.set(-splay * p.open, rise * p.open, 0);
      right.position.set(splay * p.open, rise * p.open, 0);
      objective.position.y = glass.position.y = -stroke * p.focus;
      // 探测头沿各自的斜轴推进。两个探头不能同时抢到样品上方。
      east.position.set(-Math.cos(angle) * advance * p.east, -Math.sin(angle) * advance * p.east, 0);
      south.position.set(0, -Math.sin(angle) * advance * p.south, -Math.cos(angle) * advance * p.south);
      latch.position.y = 96 * (1 - p.latch); clip.position.z = -92 * (1 - p.clip);
      wheels.forEach((w, i) => { w.rotation.z = (i ? 1 : -1) * (p.focus * stroke / M.chamber.stroke * .86 + p.lift * .35); });
      inU.value = p.inside * .42;
      U.uPower.value = p.power; U.uFade.value = THREE.MathUtils.smoothstep(o, .002, fadeIn); dissolve(U.uFade.value < 1); dockK = p.carriage;
      lamps.forEach((l, i) => U.uLampC.value[i].fromArray(l.c).multiplyScalar(l.k === 'power' ? .15 + 1.6 * p.power : l.k === 'dock' ? .25 + 1.2 * p.carriage : l.k));
      // 电子束
      const on = p.scan > 0 && p.scan < 1; beam.visible = on;
      if (on) {
        const s = p.line, y = slideTop + M.lift * p.lift + 1.5, z = 330 - 660 * s, h = M.slide.size / 2 - 8;
        const tip = M.chamber.pole + M.chamber.stroke + objective.position.y;
        beamP.set([0, tip, 0, -h, y, z, h, y, z, -h, y, z - 26, h, y, z - 26, -h, y, z + 26, h, y, z + 26]); beamGeo.attributes.position.needsUpdate = true;
        beamU.uA.value = beamGain * Math.min(1, p.scan * 30, (1 - p.scan) * 30);
      }
      track.visible = o > 0 && p.fly < 1; trackU.uHead.value = p.fly; trackU.uA.value = Math.min(1, o * 40) * (1 - clamp01((p.fly - .9) * 10));
      screen.set(p, time, expo);
      const key = [p.carriage, p.lift, p.tilt, p.gate, p.latch, p.clip, p.fly, p.open, p.focus, p.east, p.south].map((v) => v.toFixed(4)).join();
      if (key !== lastKey) { lastKey = key; shadowDirty = true; }
      return p;
    },
    // 切片的替身跟着切片走（world.js 把切片的世界矩阵给过来）
    shadowOf(matrixWorld, show) { proxy.visible = show; if (show && !proxy.matrix.equals(matrixWorld)) { proxy.matrix.copy(matrixWorld); proxy.matrixWorld.copy(matrixWorld); shadowDirty = true; } },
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
      const ch = M.chamber;
      splay = ch.splay * THREE.MathUtils.clamp(t.obsSplay, .85, 1);
      rise = ch.rise * THREE.MathUtils.clamp(t.obsSplay, .85, 1);
      advance = ch.advance * THREE.MathUtils.clamp(t.obsProbe, .5, 1);
      stroke = ch.stroke * THREE.MathUtils.clamp(t.obsFocus, .7, 1);
      beamGain = t.obsBeam; fadeIn = Math.max(.01, t.obsFade);
      U.uWear.value = t.obsWear; U.uCopper.value = t.obsCopper;
      screen.retune(t);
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
  return api;
}

// 机位与机械共用时间轴（第一项是 TOTAL 里的刻度）。运镜不急，也不来回摆。
// 全程只有三个动作：抬头看悬臂，顺着导轨平移、慢慢低头，再转向巨屏直着推进去。
// 平移时朝向守在 20° 上下，翻台和回舱由机械自己完成；机位离导轨两公里多、用长一点的焦段，闸门的灯柱才不会扑到镜头前。
// 改机位以后跑 node --test：tests/observer-camera.test.js 守着转速、折返次数和近景的掠动。
export function observationShots(aspect, end) {
  const narrow = THREE.MathUtils.smoothstep(1 / aspect, .95, 2.12);
  const mix = (a, b) => THREE.MathUtils.lerp(a, b, narrow);
  const target = end.look.toArray(), axis = end.pos.clone().sub(end.look).normalize();
  const dolly = (d) => end.pos.clone().addScaledVector(axis, d).toArray();   // 屏幕的法线上，离终点还有 d 米
  return [
    [1.5, [-3190, 365,-2260], [mix(-3230,-3330),600,-320], mix(38,66)],   // 先往东再往后退：从前景支架（-3300, -2500）的内侧过去，它不会扫过画面
    [2.95, [-2780, 450,-3620], [mix(-1870,-1900),1230,-125], mix(45,73)],
    [4.15, [-2540, 800,-2950], [-1560,850,-200], mix(36,58)],
    [5.4, [-2180,1130,-2620], [-1250,660,0], mix(32,53)],
    [6.6, [-1130,1270,-2420], [-250,735,0], mix(31,52)],
    [7.5, [-900,1240,-2200], [-110,750,0], mix(30,51)],
    [8.2, [-1120,1260,-2080], [mix(-400,-560),850,340], mix(31,52)],
    [9.4, [-2300,1370,-1760], [mix(-1440,-1600),1410,3180], mix(33,42)],
    [10.2, dolly(960), target, mix(32,36)],
    [11.05, dolly(300), target, 31],
  ];
}
