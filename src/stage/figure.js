// 人物：同一份几何用三次。
//   1 房间里的人偶（陶瓷壳、石墨关节、椅子），真实材质；
//   2 城市重组出来的那个巨大的人：同一份网格放大 K 倍，换成「由建筑构成」的虚拟材质；
//   3 切片：把它沿左右方向切成 N 片，每个切口是一张建筑剖面。
// 模型：public/models/figure.glb（tools/blender/build_figure2.py 生成），每个部件都是封闭的网格；
// 顶点色 COLOR_0 是烘好的环境遮蔽（fig2_ao.py），读进来叫 aAO：肢体叠着肢体、身体压着坐垫、壳与壳之间的缝，暗都在这里。
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { GLSL_NOISE } from './citymat.js';
import { makeSectionBaker } from './anatomy.js';

export const KIND = { body: 0, joint: 1, chair_frame: 2, chair_shell: 3, chair_leather: 4 };
const KINDS = 5;

// 读入模型，按材质合并成一份几何：position、normal、aKind、aAO，按种类分组（房间里用材质数组）
export async function loadFigure(url, onProgress = () => {}) {
  const gltf = await new GLTFLoader().loadAsync(url, (e) => { if (e.total) onProgress(e.loaded / e.total); });
  const byKind = Array.from({ length: KINDS }, () => []);
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const kindOf = (m) => KIND[m?.name] ?? (o.name.startsWith('chair') ? KIND.chair_shell : o.name.startsWith('joint') ? KIND.joint : KIND.body);
    const g = o.geometry.clone().applyMatrix4(o.matrixWorld);
    if (!g.attributes.normal) g.computeVertexNormals();
    const pos = g.attributes.position, nor = g.attributes.normal, ao = g.attributes.color || null, idx = g.index;
    const groups = g.groups.length ? g.groups : [{ start: 0, count: idx ? idx.count : pos.count, materialIndex: 0 }];
    for (const gr of groups) byKind[kindOf(mats[gr.materialIndex] || mats[0])].push({ pos, nor, ao, idx, start: gr.start, count: gr.count });
  });
  let vc = 0, ic = 0;
  for (const list of byKind) for (const p of list) { vc += p.pos.count; ic += p.count; }
  const P = new Float32Array(vc * 3), N = new Float32Array(vc * 3), Kd = new Float32Array(vc), A = new Float32Array(vc).fill(1), I = new Uint32Array(ic);
  const geo = new THREE.BufferGeometry(); let v0 = 0, i0 = 0;
  const boxFig = new THREE.Box3(), boxAll = new THREE.Box3(), tmp = new THREE.Vector3();
  byKind.forEach((list, k) => {
    const gStart = i0;
    for (const p of list) {
      for (let i = 0; i < p.pos.count; i++) {
        tmp.fromBufferAttribute(p.pos, i); P[(v0 + i) * 3] = tmp.x; P[(v0 + i) * 3 + 1] = tmp.y; P[(v0 + i) * 3 + 2] = tmp.z;
        boxAll.expandByPoint(tmp); if (k < 2) boxFig.expandByPoint(tmp);
        tmp.fromBufferAttribute(p.nor, i).normalize(); N[(v0 + i) * 3] = tmp.x; N[(v0 + i) * 3 + 1] = tmp.y; N[(v0 + i) * 3 + 2] = tmp.z;
        Kd[v0 + i] = k; if (p.ao) A[v0 + i] = p.ao.getX(i);
      }
      for (let i = 0; i < p.count; i++) I[i0 + i] = v0 + (p.idx ? p.idx.getX(p.start + i) : p.start + i);
      v0 += p.pos.count; i0 += p.count;
    }
    geo.addGroup(gStart, i0 - gStart, k);
  });
  geo.setAttribute('position', new THREE.BufferAttribute(P, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(N, 3));
  geo.setAttribute('aKind', new THREE.BufferAttribute(Kd, 1));
  geo.setAttribute('aAO', new THREE.BufferAttribute(A, 1));
  geo.setIndex(new THREE.BufferAttribute(I, 1));
  geo.computeBoundingSphere(); geo.boundingBox = boxAll.clone();
  return { geo, boxFig, boxAll, tris: ic / 3 };
}

// ---------- 1 房间里的人偶 ----------
// 烘好的遮蔽接进标准材质：间接光（环境反射、天光）压得重，直射光只压一半——主光自己有投影，
// 但投影贴图分辨不出两毫米宽的缝和指缝，这一半是替它补的。
const figU = { uAOk: { value: 1 } };   // 遮蔽的强度（Direct：人偶 · 接触阴影）
function withAO(mat) {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uAOk = figU.uAOk;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aAO; varying float vAO;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvAO = aAO;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vAO; uniform float uAOk;').replace('#include <aomap_fragment>', `#include <aomap_fragment>
      { float ao = clamp(1. - (1. - clamp(vAO, 0., 1.))*uAOk, 0., 1.), aoI = ao*ao, aoD = mix(1., ao, .5);
        reflectedLight.indirectDiffuse *= aoI; reflectedLight.indirectSpecular *= mix(aoI, 1., .2);
        reflectedLight.directDiffuse *= aoD; reflectedLight.directSpecular *= aoD;
        #ifdef USE_CLEARCOAT
          clearcoatSpecularIndirect *= mix(aoI, 1., .2); clearcoatSpecularDirect *= aoD;
        #endif
      }`);
  };
  return mat;
}
export function makeRoomFigure(fig) {
  // 质感参照分段式标准人偶：白色亮面的硬壳，下面一层深色的机械关节
  // 壳是上了釉的陶瓷感复合材料：底层缎面，上面一层薄而亮的清漆，映得出灯罩、灯带和窗框；下面的内层是哑光的深色弹性体。
  // 颜色不取纯白：留出余量，头顶和肩上的高光才不会糊成一片
  const body = new THREE.MeshPhysicalMaterial({ color: '#d9d8d5', roughness: 0.3, metalness: 0, clearcoat: 0.8, clearcoatRoughness: 0.05 });
  const joint = new THREE.MeshPhysicalMaterial({ color: '#2d2f32', roughness: 0.52, metalness: 0.3, sheen: 0.15, sheenRoughness: 0.5, sheenColor: '#8a9296' });
  const frame = new THREE.MeshStandardMaterial({ color: '#8d9093', roughness: 0.26, metalness: 1 });
  const shell = new THREE.MeshStandardMaterial({ color: '#1d140f', roughness: 0.5, metalness: 0 });
  const leather = new THREE.MeshPhysicalMaterial({ color: '#3b1014', roughness: 0.52, metalness: 0, sheen: 0.5, sheenRoughness: 0.5, sheenColor: '#a84a44' });
  [body, joint, frame, shell, leather].forEach(withAO);
  const mesh = new THREE.Mesh(fig.geo, [body, joint, frame, shell, leather]);
  mesh.castShadow = true; mesh.receiveShadow = true;
  return { mesh, mats: { body, joint, frame, shell, leather }, u: figU };
}

// 在表面按面积均匀采样 n 个点（点云的目的地）。返回局部坐标和法线
export function sampleSurface(fig, n, rnd) {
  const pos = fig.geo.attributes.position, nor = fig.geo.attributes.normal, idx = fig.geo.index, tc = idx.count / 3;
  const cum = new Float32Array(tc), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(); let total = 0;
  for (let t = 0; t < tc; t++) {
    a.fromBufferAttribute(pos, idx.getX(t * 3)); b.fromBufferAttribute(pos, idx.getX(t * 3 + 1)); c.fromBufferAttribute(pos, idx.getX(t * 3 + 2));
    total += b.sub(a).cross(c.sub(a)).length() * 0.5; cum[t] = total;
  }
  const P = new Float32Array(n * 3), Nn = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const r = rnd() * total; let lo = 0, hi = tc - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m] < r) lo = m + 1; else hi = m; }
    const i0 = idx.getX(lo * 3), i1 = idx.getX(lo * 3 + 1), i2 = idx.getX(lo * 3 + 2);
    let u = rnd(), v = rnd(); if (u + v > 1) { u = 1 - u; v = 1 - v; } const w = 1 - u - v;
    for (let k = 0; k < 3; k++) {
      P[i * 3 + k] = pos.array[i0 * 3 + k] * w + pos.array[i1 * 3 + k] * u + pos.array[i2 * 3 + k] * v;
      Nn[i * 3 + k] = nor.array[i0 * 3 + k] * w + nor.array[i1 * 3 + k] * u + nor.array[i2 * 3 + k] * v;
    }
  }
  return { P, N: Nn };
}

// ---------- 2、3 巨人和切片 ----------
const VIRT_VS = /* glsl */ `
  attribute float aKind, aAO; varying vec3 vL; varying vec3 vW; varying vec3 vN; varying float vK, vA;
  void main(){ vL = position; vK = aKind; vA = aAO; vec4 w = modelMatrix*vec4(position, 1.); vW = w.xyz; vN = normalize(mat3(modelMatrix)*normal);
    gl_Position = projectionMatrix*viewMatrix*w; }`;
// 表面：还是那个人偶——浅色的壳、深色的关节——只是现在有六百米高，壳上是世界坐标里的一套三维网格
// （每 4.2 米一层楼、每 3.6 米一开间，刻成细缝）。零星亮着的房间还在着色器里，但 giantLit 默认是 0。也就是说，这个人是一座建筑。
const VIRT_FS = /* glsl */ `
  uniform vec2 uClip; uniform float uReveal, uTime, uOp, uHover, uDim; uniform vec3 uKey;
  uniform float uKeyK, uGrooveK, uLitK, uRimK, uAOg, uLineK;   // Direct：巨人的那一组
  uniform float uCap, uBackK, uEdgeK, uCutK;   // 切口截面显示到几成；外壳内侧补成剖切线的颜色（Direct：切口边缘不漏黑）
  #if NB > 0
  uniform float uBX[NB], uBY[NB], uBA[NB];   // 每块玻璃：在哪一刀（局部 x）、下沿落到多高、有多实
  #endif
  uniform float uScale;
  varying vec3 vL; varying vec3 vW; varying vec3 vN; varying float vK, vA;
  ${GLSL_NOISE}
  // 一条细线在一个像素里占多少：近看是清楚的细缝，远到比像素还细时自然淡成一点点均匀的暗，不会变成一片点阵
  float gline(float c, float hw){ float w = max(fwidth(c), 1e-5), d = abs(fract(c + .5) - .5); return clamp((min(d + .5*w, hw) - max(d - .5*w, -hw))/w, 0., 1.); }
  void main(){
    if (vL.x < uClip.x || vL.x > uClip.y) discard;
    if (vW.y > uReveal) discard;
    if (uOp < 1. && bayer4(gl_FragCoord.xy) > uOp) discard;
    // 模型里有退化的三角形，法线是零：normalize 出来是 NaN。一个 NaN 像素会被泛光一级级摊开，
    // 成了切面页上那块方方正正、时有时无的黑。零法线就当它朝上
    vec3 N = dot(vN, vN) > 1e-12 ? normalize(vN) : vec3(0., 1., 0.); bool back = !gl_FrontFacing; if (back) N = -N;
    vec3 V = normalize(cameraPosition - vW);
    bool chair = vK > 1.5, joint = vK > .5 && vK < 1.5;
    vec3 base = joint ? vec3(.018,.022,.024) : vK < .5 ? vec3(.5,.54,.52) : vK < 2.5 ? vec3(.2,.22,.22) : vK < 3.5 ? vec3(.055,.062,.06) : vec3(.12,.09,.085);
    float key = max(dot(N, uKey), 0.), fill = N.y*.5 + .5;
    // 一盏主光把体块雕出来：亮面是浅色的壳，暗面沉进夜里
    // 巨人没有投影，烘好的遮蔽替它把肢体之间、身体和椅子之间压暗：这样六百米高的体块才有分量
    float ao = clamp(1. - (1. - clamp(vA, 0., 1.))*uAOg, 0., 1.);
    vec3 col = base*(vec3(.03,.045,.046)*(.3 + .7*fill)*ao + vec3(.5,.56,.54)*uKeyK*pow(key, 1.4)*mix(.18, 1., ao*ao));
    // 建筑的痕迹：楼层线、开间线、亮着的房间
    vec3 q = vL*uScale/vec3(3.6, 4.2, 3.6);
    float fl = gline(q.y, .035), bx = max(gline(q.x, .022), gline(q.z, .022));
    float big = max(gline(q.y/6., .012), max(gline(q.x/6., .009), gline(q.z/6., .009)));
    vec3 jade = vec3(.5,.92,.76);
    float groove = max(max(fl*.75, bx*.45), big);
    col *= max(0., 1. - .62*groove*uGrooveK*(joint ? .2 : 1.));
    col += jade*big*.018*uGrooveK;
    vec3 cell = floor(q); float hsh = h11(dot(cell, vec3(1.,57.,113.)));
    float far = smoothstep(.25, .8, max(fwidth(q.y), max(fwidth(q.x), fwidth(q.z))));
    float litP = (chair ? .02 : .055)*uLitK;
    float lit = step(1. - litP, hsh)*(.75 + .25*sin(uTime*(.3 + hsh*2.) + hsh*40.));
    vec3 wc = mix(vec3(.87,1.,.956), vec3(.51,.91,.75), step(.4, h11(hsh*91.)));
    col += mix(wc*lit, wc*litP, far)*1.1*(joint ? 0. : 1.);
    // 轮廓光
    float fr = pow(1. - max(dot(N, V), 0.), 3.4);
    col += jade*fr*(joint ? .1 : .2)*uRimK;
    // 正在成形的那一圈
    col += vec3(.8,1.,.92)*exp(-max(uReveal - vW.y, 0.)/5.)*mix(.39,.085,abs(N.y));
    // 玻璃穿过身体的地方：沿着相交的那一圈亮一道细线，刀口（玻璃的下沿）正切到的地方最亮
    #if NB > 0
    for (int k = 0; k < NB; k++) {
      if (uBA[k] < .003) continue;
      float d = abs(vL.x - uBX[k]), w = max(fwidth(vL.x)*1.3, .0012);
      float on = (1. - smoothstep(w*.45, w, d))*step(uBY[k], vL.y);
      float edge = exp(-max(vL.y - uBY[k], 0.)/.014);
      col += vec3(.6,1.,.86)*on*uBA[k]*(.45 + 2.6*edge)*uLineK;
    }
    #endif
    // 看得见外壳内侧，只能是从切口看进去、截面没盖到的地方：截面遮罩比外壳的几何粗一点，
    // 切口边上会漏出一圈一两个像素的内侧，镜头一动就闪黑。截面出来以后，把内侧画成剖切线的颜色，
    // 漏出来的就是剖切线的一部分；截面还没出来时内侧仍是暗的
    if (back) col = mix(vec3(.004,.007,.006), vec3(.85,1.,.94)*.55*uEdgeK*uCutK, clamp(uCap*uBackK, 0., 1.));
    col *= 1. + .6*uHover; col *= uDim;
    if (any(isnan(col)) || any(isinf(col))) col = vec3(0.);   // 兜底：别处再出 NaN 也不让它进泛光
    gl_FragColor = vec4(col, 1.);
  }`;

// 切口：一张建筑剖面。楼板、柱网、亮着的房间，外圈一道剖切线
const CAP_VS = /* glsl */ `varying vec2 vUv; varying vec3 vW; void main(){ vUv = uv; vec4 w = modelMatrix*vec4(position, 1.); vW = w.xyz; gl_Position = projectionMatrix*viewMatrix*w; }`;
const CAP_FS = /* glsl */ `
  uniform sampler2D uMask; uniform float uTime, uShow, uHover, uDim, uSeed, uTexel, uCutK; uniform vec2 uSize;
  varying vec2 vUv; varying vec3 vW;
  ${GLSL_NOISE}
  float ln(float c, float hw){ float w = max(fwidth(c), 1e-5), d = abs(fract(c + .5) - .5); return clamp((min(d + .5*w, hw) - max(d - .5*w, -hw))/w, 0., 1.); }
  void main(){
    vec4 m = texture2D(uMask, vUv); float body = m.r, chair = m.g, ins = max(body, chair);
    if (ins < .5 || uShow < .002) discard;
    // 外轮廓（剖切线）：掩膜的边
    float o = uTexel*1.6;
    float mn = min(min(max(texture2D(uMask, vUv + vec2(o, 0.)).r, texture2D(uMask, vUv + vec2(o, 0.)).g), max(texture2D(uMask, vUv - vec2(o, 0.)).r, texture2D(uMask, vUv - vec2(o, 0.)).g)),
                   min(max(texture2D(uMask, vUv + vec2(0., o)).r, texture2D(uMask, vUv + vec2(0., o)).g), max(texture2D(uMask, vUv - vec2(0., o)).r, texture2D(uMask, vUv - vec2(0., o)).g)));
    float edge = 1. - smoothstep(.2, .8, mn);
    vec2 p = (vUv - .5)*uSize;                   // 切口平面上的米
    vec2 q = vec2(p.x/3.6, vW.y/4.2), cell = floor(q), cf = fract(q);
    float far = smoothstep(.2, .7, max(fwidth(q.x), fwidth(q.y)));
    vec3 jade = vec3(.5,.92,.76);
    vec3 col = vec3(.008,.014,.013);
    float isBody = step(.5, body);
    // 楼板和柱网
    float slab = ln(q.y, .06), col3 = ln(q.x/3., .02), wall = ln(q.x, .025);
    col += jade*(slab*.3 + col3*.26 + wall*.045)*mix(.45, 1., isBody);
    // 核心筒：几道竖向的暗带
    float core = smoothstep(.62, .7, vn2(vec2(floor(q.x/5.)*3.1 + uSeed*7., 1.3)));
    col *= 1. - .55*core*isBody;
    // 亮着的房间
    float hsh = h21(cell + uSeed*31.), litP = mix(.03, .085, isBody)*(1. - .7*core);
    float room = smoothstep(.1, .16, cf.x)*smoothstep(.1, .16, 1. - cf.x)*smoothstep(.12, .2, cf.y)*smoothstep(.06, .12, 1. - cf.y);
    float lit = step(1. - litP, hsh)*(.8 + .2*sin(uTime*(.25 + hsh*1.5) + hsh*50.));
    vec3 wc = mix(vec3(.84,1.,.95),vec3(.45,1.,.76),step(.58,h11(hsh*17.)));
    col += mix(wc*lit*room*(.5 + .5*cf.y), wc*litP*.55, far)*1.7;
    // 椅子的剖面：斜线填充
    float hatch = ln((p.x + p.y)/5., .1);
    col = mix(col, vec3(.01,.016,.015) + jade*hatch*.16, (1. - isBody));
    col += vec3(.85,1.,.94)*edge*.8;
    col *= (.55 + .45*uShow)*(1. + .45*uHover)*uDim*uCutK;
    gl_FragColor = vec4(col*uShow, 1.);
  }`;

// 切口：虚拟解剖（anatomy.js 烘好的贴图：颜色 + 起伏）。按起伏算法线，场景的主光照亮；
// 外面一圈剖切线还是从人体的掩膜来（和点选用的是同一张）
const ANAT_VS = /* glsl */ `varying vec2 vUv; varying vec3 vW, vT, vB, vNn;
  void main(){ vUv = uv; vec4 w = modelMatrix*vec4(position, 1.); vW = w.xyz;
    mat3 m = mat3(modelMatrix); vT = normalize(m*vec3(1.,0.,0.)); vB = normalize(m*vec3(0.,1.,0.)); vNn = normalize(m*vec3(0.,0.,1.));
    gl_Position = projectionMatrix*viewMatrix*w; }`;
const ANAT_FS = /* glsl */ `
  uniform sampler2D uTex, uMask; uniform float uTime, uShow, uHover, uDim, uTexel, uMaskTexel, uCutK, uRelief, uSheen, uAmb, uEdgeK, uMmPx; uniform vec3 uKey;
  varying vec2 vUv; varying vec3 vW, vT, vB, vNn;
  void main(){
    vec4 m = texture2D(uMask, vUv); float ins = max(m.r, m.g);
    if (ins < .5 || uShow < .002) discard;
    float o = uMaskTexel*1.6;
    float mn = min(min(max(texture2D(uMask, vUv + vec2(o, 0.)).r, texture2D(uMask, vUv + vec2(o, 0.)).g), max(texture2D(uMask, vUv - vec2(o, 0.)).r, texture2D(uMask, vUv - vec2(o, 0.)).g)),
                   min(max(texture2D(uMask, vUv + vec2(0., o)).r, texture2D(uMask, vUv + vec2(0., o)).g), max(texture2D(uMask, vUv - vec2(0., o)).r, texture2D(uMask, vUv - vec2(0., o)).g)));
    float edge = 1. - smoothstep(.2, .8, mn);
    vec4 c = texture2D(uTex, vUv);
    // 起伏 → 法线（切面平面里的两个方向，加上朝外的那个）
    float e = uTexel*1.5;
    float hx = texture2D(uTex, vUv + vec2(e, 0.)).a - texture2D(uTex, vUv - vec2(e, 0.)).a;
    float hy = texture2D(uTex, vUv + vec2(0., e)).a - texture2D(uTex, vUv - vec2(0., e)).a;
    float k = uRelief/(2.*1.5*uMmPx);                                 // 起伏的 1 = uRelief 毫米
    vec3 Nf = gl_FrontFacing ? vNn : -vNn;
    vec3 N = normalize(Nf - vT*hx*k - vB*hy*k);
    vec3 V = normalize(cameraPosition - vW);
    float dif = max(dot(N, uKey), 0.), wrap = max(dot(N, uKey)*.5 + .5, 0.);
    vec3 col = c.rgb*(uAmb + .9*dif + .25*wrap);
    // 很淡的一层光泽：数字雕塑的表面，不是湿的组织，也不是塑料
    float sp = pow(max(dot(reflect(-uKey, N), V), 0.), 28.);
    col += vec3(.55,.75,.68)*sp*uSheen*(.05 + .6*c.a*c.a)*.12;
    col += vec3(.85,1.,.94)*edge*.55*uEdgeK;
    col *= (.55 + .45*uShow)*(1. + .35*uHover)*uDim*uCutK;
    gl_FragColor = vec4(col*uShow, 1.);
  }`;

export function makeGiant(fig, renderer, { slices = 9, K = 480, shared, anat = null, S: bakeS = 2048 }) {
  const group = new THREE.Group(); group.scale.setScalar(K);
  const box = fig.boxAll, x0 = box.min.x - 0.002, x1 = box.max.x + 0.002, sw = (x1 - x0) / slices;
  const cuts = Array.from({ length: slices + 1 }, (_, i) => x0 + i * sw);
  const cy = (box.min.y + box.max.y) / 2, cz = (box.min.z + box.max.z) / 2;
  const half = Math.max(box.max.y - box.min.y, box.max.z - box.min.z) / 2 * 1.04; // 切口贴图覆盖的正方形（局部米）

  // --- 每片只画和它相交的三角形 ---
  const pos = fig.geo.attributes.position, idx = fig.geo.index, lists = Array.from({ length: slices }, () => []);
  for (let t = 0; t < idx.count; t += 3) {
    const a = idx.getX(t), b = idx.getX(t + 1), c = idx.getX(t + 2), xa = pos.getX(a), xb = pos.getX(b), xc = pos.getX(c);
    const lo = Math.max(0, Math.floor((Math.min(xa, xb, xc) - x0) / sw)), hi = Math.min(slices - 1, Math.floor((Math.max(xa, xb, xc) - x0) / sw));
    for (let s = lo; s <= hi; s++) lists[s].push(a, b, c);
  }

  // --- 切口的实心区域：绕数法。从切口往里看，背面比正面多的地方就在实体里面 ---
  const S = 1024, rt = new THREE.WebGLRenderTarget(S, S, { depthBuffer: false });
  const cam = new THREE.OrthographicCamera(-half, half, half, -half, 0.01, 10);
  const windMat = new THREE.ShaderMaterial({
    side: THREE.DoubleSide, depthTest: false, depthWrite: false, transparent: true,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendEquation: THREE.AddEquation,
    uniforms: { uCut: { value: 0 }, uChair: { value: 0 } },
    vertexShader: 'attribute float aKind; varying float vX; varying float vK; void main(){ vX = position.x; vK = aKind; gl_Position = projectionMatrix*modelViewMatrix*vec4(position, 1.); }',
    fragmentShader: 'uniform float uCut, uChair; varying float vX; varying float vK; void main(){ if (vX > uCut) discard; if ((vK > 1.5) != (uChair > .5)) discard; gl_FragColor = gl_FrontFacing ? vec4(0., 1./255., 0., 0.) : vec4(1./255., 0., 0., 0.); }',
  });
  const windScene = new THREE.Scene(); const windMesh = new THREE.Mesh(fig.geo, windMat); windMesh.frustumCulled = false; windScene.add(windMesh);
  const buf = new Uint8Array(S * S * 4);
  function maskAt(x) {
    cam.position.set(x + 5, cy, cz); cam.lookAt(x, cy, cz); cam.updateMatrixWorld();
    const data = new Uint8Array(S * S * 4), prev = renderer.getRenderTarget(), col = renderer.getClearColor(new THREE.Color()), al = renderer.getClearAlpha();
    for (let pass = 0; pass < 2; pass++) {
      windMat.uniforms.uCut.value = x; windMat.uniforms.uChair.value = pass;
      renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 0); renderer.clear(); renderer.render(windScene, cam);
      renderer.readRenderTargetPixels(rt, 0, 0, S, S, buf);
      for (let i = 0; i < S * S; i++) data[i * 4 + pass] = buf[i * 4] > buf[i * 4 + 1] ? 255 : 0;
    }
    for (let i = 0; i < S * S; i++) data[i * 4 + 3] = 255;
    renderer.setRenderTarget(prev); renderer.setClearColor(col, al);
    const tex = new THREE.DataTexture(data, S, S, THREE.RGBAFormat); tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearMipmapLinearFilter; tex.generateMipmaps = true; tex.needsUpdate = true;
    return tex;
  }
  const masks = cuts.map((x, i) => (i === 0 || i === slices ? null : maskAt(x)));
  rt.dispose(); windMat.dispose();

  // --- 切口里面：每一刀烘一张虚拟解剖的截面 ---
  const anatU = { uRelief: { value: 2.4 }, uSheen: { value: 1 }, uAmb: { value: 0.26 }, uEdgeK: { value: 1 }, uMmPx: { value: (half * 2 * 1000) / bakeS }, uTexel: { value: 1 / bakeS } };
  let baker = null, sections = [];
  if (anat) {
    baker = makeSectionBaker(renderer, { fig, anat, S: bakeS, half, cy, cz });
    sections = cuts.map((x, i) => { if (i === 0 || i === slices) return null; const t = baker.target(); baker.bake(x, t, i * 0.37); return t; });
    // 烘完以后，正式页面里用不着人体的几何和烘焙用的中间贴图了（手机的显存要紧）；开发时留着给 Direct 重烘
    if (!import.meta.env.DEV) { baker.dispose(); anat.geo.dispose(); baker = null; }
  }

  // --- 切片 ---
  const NB = slices - 1;   // 玻璃的块数 = 刀数
  const paneU = { uBX: { value: cuts.slice(1, slices) }, uBY: { value: new Array(NB).fill(9) }, uBA: { value: new Array(NB).fill(0) } };
  const giantU = { uScale: { value: K }, uKeyK: { value: 1 }, uGrooveK: { value: 1 }, uLitK: { value: 1 }, uRimK: { value: 1 }, uAOg: { value: 1 }, uLineK: { value: 1 }, uCutK: { value: 1 }, uBackK: { value: 1 } };
  const capGeo = new THREE.PlaneGeometry(half * 2, half * 2);
  const slabs = [];
  for (let i = 0; i < slices; i++) {
    const g = new THREE.Group(); group.add(g);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', fig.geo.attributes.position); geo.setAttribute('normal', fig.geo.attributes.normal); geo.setAttribute('aKind', fig.geo.attributes.aKind); geo.setAttribute('aAO', fig.geo.attributes.aAO);
    geo.setIndex(lists[i]); geo.boundingSphere = fig.geo.boundingSphere;
    const mat = new THREE.ShaderMaterial({ vertexShader: VIRT_VS, fragmentShader: VIRT_FS, side: THREE.DoubleSide, defines: { NB },
      uniforms: { uClip: { value: new THREE.Vector2(cuts[i], cuts[i + 1]) }, uReveal: shared.uReveal, uTime: shared.uTime, uOp: i === 0 ? { value: 1 } : shared.uOp, uKey: shared.uKey, uHover: { value: 0 }, uGlow: { value: 0 }, uDim: { value: 1 }, uCap: shared.uCap, uEdgeK: anatU.uEdgeK, ...paneU, ...giantU } });
    const mesh = new THREE.Mesh(geo, mat); mesh.frustumCulled = false; g.add(mesh);
    const caps = [];
    // 镜头在人的左前方（+X 一侧），所以每片朝 +X 的那个切口是看得见的主面
    for (const [k, sign] of [[i, -1], [i + 1, 1]]) {
      if (!masks[k]) continue;
      const cm = sections[k]
        ? new THREE.ShaderMaterial({ vertexShader: ANAT_VS, fragmentShader: ANAT_FS, side: THREE.DoubleSide,
          uniforms: { uTex: { value: sections[k].texture }, uMask: { value: masks[k] }, uMaskTexel: { value: 1 / S }, uTime: shared.uTime, uShow: shared.uCap, uHover: mat.uniforms.uHover, uDim: mat.uniforms.uDim, uCutK: giantU.uCutK, uKey: shared.uKey, ...anatU } })
        : new THREE.ShaderMaterial({ vertexShader: CAP_VS, fragmentShader: CAP_FS, side: THREE.DoubleSide,
        uniforms: { uMask: { value: masks[k] }, uTime: shared.uTime, uShow: shared.uCap, uHover: mat.uniforms.uHover, uDim: mat.uniforms.uDim, uSeed: { value: k * 0.37 + 0.11 }, uTexel: { value: 1 / S }, uCutK: giantU.uCutK, uSize: { value: new THREE.Vector2(half * 2 * K, half * 2 * K) } } });
      const cap = new THREE.Mesh(capGeo, cm);
      // 掩膜是从 +X 往 −X 看着画的：屏幕向右是 −Z。平面绕 Y 转 +90° 后，它的 +x 正好朝 −Z
      cap.rotation.y = Math.PI / 2; cap.position.set(cuts[k] + sign * 0.00004, cy, cz); cap.frustumCulled = false;
      g.add(cap); caps.push(cap);
    }
    const bounds = new THREE.Box3(), point = new THREE.Vector3();
    for (const vi of lists[i]) bounds.expandByPoint(point.fromBufferAttribute(pos,vi));
    const center = bounds.getCenter(new THREE.Vector3());
    slabs.push({ group: g, mesh, mat, caps, center, a: cuts[i], b: cuts[i + 1], hv: 0, baseZ: 0, box: new THREE.Box3(new THREE.Vector3(cuts[i], box.min.y, box.min.z), new THREE.Vector3(cuts[i + 1], box.max.y, box.max.z)) });
  }

  // --- 玻璃：每一片都夹在两块玻璃之间，像一张张装了片的标本 ---
  // 九片 × 前后各一块 = 十八块玻璃板，每块跟着自己那一片走（挂在那一片的组里：拉开、错开、抽出来都带着）。
  // 落下的时候它们是十道：最外面两道各一块（落在他身体两侧，不切到他），中间八道各是背靠背的两块，
  // 一起砸下来把他切开；拉开时每道一分为二，各自贴着自己那一片的切口。
  // 每块比人高三成、宽过人和椅子、厚两米半，落定以后整块都在画面里，看得出是一块块板。夜里的玻璃靠三样东西读出来：
  // 发绿的厚边和倒角、斜着看时的反光、透过它看到的东西被压暗一点。
  const ND = slices + 1;   // 落下的道数（切面的个数）
  const gH = (box.max.y - box.min.y) * 1.3, gW = (box.max.z - box.min.z) * 1.24, gT = 0.0052;
  const glassGeo = new THREE.BoxGeometry(gT, gH, gW); glassGeo.translate(0, gH / 2, 0);   // 原点在底边中点
  const GLASS_VS = /* glsl */ `varying vec3 vW, vN, vL, vON;
    void main(){ vL = position; vON = normal; vec4 w = modelMatrix*vec4(position, 1.); vW = w.xyz; vN = normalize(mat3(modelMatrix)*normal); gl_Position = projectionMatrix*viewMatrix*w; }`;
  const GLASS_FS = /* glsl */ `
    uniform float uA, uV, uFlash, uH, uW, uEdgeK, uHotK, uReflK, uTintK, uDim, uGlow; uniform vec3 uKey;   // uDim：它那一片的亮度（选中别的片时跟着压暗）
    varying vec3 vW, vN, vL, vON;
    ${GLSL_NOISE}
    void main(){
      vec3 jade = vec3(.5,.95,.8);
      // 下落时底边是一道发烫的刀口，上面拖一点很淡、随速度变长的余光；落地那一下整条底边闪一下
      float hot = (uV*uV*(exp(-vL.y/.005) + .16*exp(-vL.y/(.015 + .035*uV))) + uFlash*exp(-vL.y/.03))*uHotK;
      if (abs(vON.x) < .5) {                      // 厚边：玻璃的边在夜里是一条发绿的亮线
        gl_FragColor = vec4((vec3(.2,.5,.42)*.55*uEdgeK + jade*hot*2.2)*uA*uDim*(1. + 2.1*uGlow), min(1., .75*uEdgeK + hot*.2)*uA*uDim); return;
      }
      vec3 V = normalize(cameraPosition - vW), N = normalize(vN);
      // 几百米高的板子不会绝对平：很缓的波，反光跟着起伏
      vec3 tg = normalize(cross(N, vec3(0., 1., 0.)));
      N = normalize(N + vec3(0., 1., 0.)*(vn2(vec2(vL.z*2.3, vL.y*1.3) + 7.) - .5)*.06 + tg*(vn2(vec2(vL.z*1.1, vL.y*3.) + 2.) - .5)*.05);
      float F = .04 + .96*pow(1. - abs(dot(N, V)), 5.);
      vec3 R = reflect(-V, N);
      // 映出来的夜：地平线上一圈很淡的余光，往上是深青，地面那一侧几乎全黑；加上主光的一点高光
      // 压得很暗：夜里的玻璃不是一块发光的板子，是一层几乎看不见的东西，靠边和刀口读出来
      vec3 env = mix(vec3(.002,.004,.004), mix(vec3(.022,.04,.037), vec3(.004,.008,.008), smoothstep(0., .3, R.y)), smoothstep(-.05, .02, R.y));
      env += vec3(.9,1.,.95)*pow(max(dot(R, uKey), 0.), 120.)*.7;
      // 倒角：四条边接住光
      float e = min(min(vL.y, uH - vL.y), min(vL.z + uW*.5, uW*.5 - vL.z)), fw = fwidth(e);
      float bev = 1. - smoothstep(.0014, .0014 + fw*1.5, e);
      vec3 col = env*F*1.2*uReflK + vec3(.01,.026,.022)*.12*uTintK + jade*bev*.3*uEdgeK + jade*hot*1.3;
      float a = clamp(.07*uTintK + F*.45*min(uReflK, 1.5) + bev*.35*uEdgeK + hot*.25, 0., .95);
      gl_FragColor = vec4((col*(1. + .5*uGlow) + vec3(.0018,.005,.0042)*uGlow)*uA*uDim, a*uA*uDim);
    }`;
  const glassU = { uEdgeK: { value: 1 }, uHotK: { value: 1 }, uReflK: { value: 1 }, uTintK: { value: 1 } };   // 所有玻璃共用（Direct：玻璃）
  // sheets：{ m 网格, plane 属于第几道（0…slices）, side 在自己那一片的哪一侧（−1 背着镜头，+1 朝着镜头） }
  const sheets = [];
  slabs.forEach((s, i) => {
    for (const [plane, side] of [[i, -1], [i + 1, 1]]) {
      const m = new THREE.Mesh(glassGeo, new THREE.ShaderMaterial({ vertexShader: GLASS_VS, fragmentShader: GLASS_FS, transparent: true, depthWrite: false,
        blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,   // 预乘：自己的光加上去，身后的东西压暗 a
        uniforms: { uA: { value: 0 }, uV: { value: 0 }, uFlash: { value: 0 }, uH: { value: gH }, uW: { value: gW }, uKey: shared.uKey, uDim: s.mat.uniforms.uDim, uGlow: s.mat.uniforms.uGlow, ...glassU } }));
      m.visible = false; m.renderOrder = 7; m.frustumCulled = false; s.group.add(m); sheets.push({ m, plane, side }); (s.panes ||= []).push(m);
    }
  });
  const panes = sheets.map((sh) => sh.m);
  // 落地的冲击：沿着玻璃底边，一圈光贴着地面扩出去，越扩越慢，里面扬起一点尘
  const shockU = { uSX: { value: cuts.slice() }, uAge: { value: new Array(ND).fill(99) }, uCz: { value: cz }, uHW: { value: gW / 2 }, uR: { value: 1 }, uK: { value: 1 } };
  const sx0 = box.min.x - 3, sx1 = box.max.x + 3, sz0 = cz - gW / 2 - 3, sz1 = cz + gW / 2 + 3;   // 留够冲击波放大到 3 倍的地方
  const shockGeo = new THREE.PlaneGeometry(sx1 - sx0, sz1 - sz0); shockGeo.rotateX(-Math.PI / 2); shockGeo.translate((sx0 + sx1) / 2, 0.0012, (sz0 + sz1) / 2);
  const shock = new THREE.Mesh(shockGeo, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, defines: { ND }, uniforms: shockU,
    vertexShader: 'varying vec3 vL; void main(){ vL = position; gl_Position = projectionMatrix*modelViewMatrix*vec4(position, 1.); }',
    fragmentShader: /* glsl */ `
      uniform float uSX[ND], uAge[ND], uCz, uHW, uR, uK; varying vec3 vL;
      ${GLSL_NOISE}
      void main(){
        float sum = 0.;
        for (int k = 0; k < ND; k++) {
          float a = uAge[k]; if (a > 5.) continue;
          float dd = length(vec2(abs(vL.x - uSX[k]), max(abs(vL.z - uCz) - uHW, 0.)));
          float g = 1. - exp(-a*2.2), r = .8*g*uR, w = (.006 + .05*g)*uR;
          float q = (dd - r)/w;   // 不用 pow(负数, 2.)：在有的显卡上是 NaN，泛光会把它放大成黑色方块
          sum += exp(-q*q)*exp(-a*1.3)*.9;                                       // 冲击波
          sum += exp(-dd/.014)*exp(-a*5.)*1.6;                                                     // 落地那一下
          sum += smoothstep(r, r*.3, dd)*(.35 + .65*vn2(vL.xz*34. + vec2(a*.6, 0.)))*exp(-a*1.1)*.22; // 扬起的尘
        }
        gl_FragColor = vec4(vec3(.55,1.,.85)*sum*uK, 1.);
      }` }));
  shock.visible = false; shock.renderOrder = 6; shock.frustumCulled = false; group.add(shock);

  // 下落的节奏（单位：layout 的 cut，0…1）：每一道从静止开始按重力加速，落地，地面一沉再定住；
  // 下一块在前一块快落地时才松手，所以是一块接一块。从离镜头远的一侧到近的一侧
  // 这些都可以在 Direct 的「玻璃」里调（setGlass）：
  //   overlap 下落要多久（以两块之间的间隔为单位；1 = 前一块落地时下一块刚松手，大于 1 就有一段重叠）
  //   grav    下落的曲线：2 是自由落体（越落越快），越大越像最后一下砸下来；1 是匀速
  //   drop    从多高松手（倍数，1 = 底边在人头顶上方大约一个人高）；dip 落地下沉多少（倍数）
  //   order   0 从离镜头远的一侧到近的一侧，1 反过来，2 从中间往两边
  const SETTLE = 0.04, DROP = 1.75, DIP = 0.006;
  const G = { overlap: 1.12, grav: 2, drop: 1, dip: 1, order: 0, thick: 1, height: 1 };
  // dropN：最左边去掉几片。椅子比人宽，最左边那一片切到的只有椅子的边。
  // 合在一起时它还在（不然椅子缺一角），拉开时淡掉；它那一侧的玻璃不落、不夹，编号从下一片开始数
  let GAP = 0, FALL = 0, rank = [], dropN = 0;
  function schedule() {
    const nd = ND - dropN;
    GAP = (1 - SETTLE) / (nd - 1 + G.overlap); FALL = GAP * G.overlap;
    const ids = Array.from({ length: nd }, (_, j) => j + dropN), mid = dropN + (nd - 1) / 2;
    const seq = G.order === 1 ? ids.reverse() : G.order === 2 ? ids.sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid) || a - b) : ids;
    rank = new Array(ND).fill(1e3); seq.forEach((j, r) => { rank[j] = r; });   // 去掉的那几道永远不落
  }
  schedule();
  const paneAt = (cut, j) => {
    const f = (cut - rank[j] * GAP) / FALL, top = DROP * G.drop;
    if (f <= 0) return { y: top, v: 0, on: 0 };
    if (f < 1) return { y: top * (1 - Math.pow(f, G.grav)), v: Math.pow(f, Math.max(0, G.grav - 1)), on: 1 };
    const s = Math.min(1, ((f - 1) * FALL) / SETTLE);
    return { y: -DIP * G.dip * Math.sin(Math.PI * s) * (1 - 0.5 * s), v: 0, on: 1 };
  };

  const ray = new THREE.Ray(), inv = new THREE.Matrix4(), hit = new THREE.Vector3();
  const glassBox = new THREE.Box3();
  return {
    group, slabs, cuts, sw, half, cy, cz, K,
    fx: [...panes, shock],                                  // 预热时要一起编译的东西
    impacts: () => Array.from({ length: ND }, (_, j) => (rank[j] >= 1e3 ? 99 : rank[j] * GAP + FALL)),
    // 还在的切片（编号、悬停、点选只认这些）
    get shown() { return slabs.map((s, i) => i).filter((i) => i >= dropN); },
    setDrop(n) { dropN = Math.max(0, Math.min(1, n | 0)); slabs.forEach((s, i) => { s.gone = i < dropN; }); schedule(); },   // 每一道玻璃落地的那一刻（cut 的单位）
    u: giantU,
    // Direct 的「切口里面」：起伏、光泽这些即时生效；颜色和纹理是烘进贴图的，改了要重烘（rebake）
    anat: anatU, bakeParams: baker ? baker.params : null, sections,
    rebake() { if (!baker) return; sections.forEach((t, i) => { if (t) baker.bake(cuts[i], t, i * 0.37); }); },
    // Direct 的「玻璃」和「巨人」两组滑块
    setGlass(t) {
      Object.assign(G, { overlap: t.glassOverlap, grav: t.glassGravity, drop: t.glassDrop, dip: t.glassDip, order: +t.glassOrder, thick: t.glassThick, height: t.glassHeight });
      schedule(); panes.forEach((m) => m.scale.set(G.thick, G.height, 1));
      glassU.uEdgeK.value = t.glassEdge; glassU.uHotK.value = t.glassHot; glassU.uReflK.value = t.glassRefl; glassU.uTintK.value = t.glassTint;
      shockU.uR.value = t.shockSize; shockU.uK.value = t.shockBright; giantU.uLineK.value = t.glassLine;
    },
    // gap：相邻两片之间拉开多少（以片厚为单位）；shear：每一片比前一片往后错多少（同样以片厚为单位）。
    // 镜头在 +X 一侧：靠近镜头的片往后退，后面每一片的切口就露出前缘那一条（头、手、膝），像一叠错开的剖面图。
    // cut：玻璃落下的进度 0…1；glass：拉开以后玻璃还有多实（1 = 一直夹着）
    layout(gap, shear, cut, capShow, glass = 1) {
      const n = slices, mid = (n - 1 + dropN) / 2;   // 去掉的片不算，剩下的居中
      slabs.forEach((s, i) => { s.group.position.x = (i - mid) * sw * gap; s.baseZ = -(i - mid) * sw * shear; });
      shared.uCap.value = capShow;
      // 去掉的片：合在一起时还在，拉开时跟着切口亮起来的节奏淡掉；它的切口不显示
      slabs[0].mat.uniforms.uOp.value = shared.uOp.value * (slabs[0].gone ? 1 - capShow : 1);
      slabs[0].mesh.visible = slabs[0].mat.uniforms.uOp.value > 0.01;   // 抖动的阈值有 1/16 是 0：淡到底时要整个藏起来，不然留一层点
      slabs.forEach((s) => s.caps.forEach((c) => { c.visible = !s.gone; }));
      // 每块板贴在自己那一片的切口外侧（板在组里，位置是相对这一片的）；落下的高度按它属于哪一道算
      const off = gT * G.thick / 2 + 0.0003;
      for (const { m, plane, side } of sheets) {
        const owner = slabs[side < 0 ? plane : plane - 1];
        const p = paneAt(cut, plane), a = owner.gone ? 0 : p.on * glass, u = m.material.uniforms;
        m.position.set(cuts[plane] + side * off, p.y, cz);
        u.uA.value = a; u.uV.value = p.v; m.visible = a > 0.003;
      }
      // 玻璃穿过身体的那一圈亮线：只有中间八道切到他
      for (let j = 0; j < NB; j++) { const p = paneAt(cut, j + 1); paneU.uBY.value[j] = p.y; paneU.uBA.value[j] = gap < 0.02 ? p.on * glass : 0; }
    },
    // 抽出一片来看时，它的两块玻璃跟着它；别的片（连同它们的玻璃）由 world.js 调暗或藏起来。这里不用再单独处理玻璃
    isolate() {},
    // 落地以后过了多少秒（真实时间，由 world.js 记），给冲击波和底边的闪光
    hits(ages) {
      ages.forEach((a, j) => { shockU.uAge.value[j] = a; });
      for (const { m, plane } of sheets) { const a = ages[plane]; m.material.uniforms.uFlash.value = a < 3 ? Math.exp(-a * 7) : 0; }
      shock.visible = ages.some((a) => a < 5);
    },
    // 指针指着哪一片（−1 = 没有）
    pick(raycaster) {
      group.updateMatrixWorld(true); let best = -1, bd = Infinity;
      slabs.forEach((s, i) => {
        if (s.gone) return;
        inv.copy(s.group.matrixWorld).invert(); ray.copy(raycaster.ray).applyMatrix4(inv);
        // 粗筛：玻璃在的时候用玻璃那么大的盒子（玻璃比人高、比椅子宽）
        const gb = s.panes.some((m) => m.visible) ? glassBox.set(glassBox.min.set(s.a - 0.01, -0.01, cz - gW / 2), glassBox.max.set(s.b + 0.01, gH * G.height, cz + gW / 2)) : s.box;
        if (!ray.intersectBox(gb, hit)) return;
        // 包围盒只用于粗筛。表面沿用着色器的切割范围，截面沿用真实绕数掩膜。
        const hits = raycaster.intersectObject(s.mesh, false);
        if (shared.uCap.value > .002) raycaster.intersectObjects(s.caps,false,hits);
        // 夹着这一片的两块玻璃也能点：点玻璃就是选这一片
        raycaster.intersectObjects(s.panes.filter((m) => m.visible), false, hits);
        for (const h of hits) {
          if (h.distance >= bd) break;
          if (s.panes.includes(h.object)) { bd = h.distance; best = i; break; }
          if (h.object === s.mesh) {
            hit.copy(h.point).applyMatrix4(inv);
            if (hit.x < s.a || hit.x > s.b) continue;
          } else {
            const data = h.object.material.uniforms.uMask.value.image.data;
            const k = 4*(Math.min(S-1,Math.floor(h.uv.y*S))*S + Math.min(S-1,Math.floor(h.uv.x*S)));
            if (!data[k] && !data[k+1]) continue;
          }
          bd = h.distance; best = i; break;
        }
      });
      return best;
    },
  };
}
