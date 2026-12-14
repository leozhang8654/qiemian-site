// 切口里面：虚拟解剖。
// 这个人是城市的数据重组出来的；外面是没有性别、没有身份的人偶，切开以后，里面却是一具完整的人体：
// 骨、肌肉、筋膜、脑、心、肺、肝、肠、血管、神经。只是这些组织都不是血肉，是信息模拟出来的。
//
// 模型：public/models/anatomy.bin（tools/blender/build_anatomy.py 生成）。它来自 Z-Anatomy（CC BY-SA 4.0，
// 基于 BodyParts3D），在 Blender 里按人偶自己的骨架和蒙皮装进外壳、摆成同一个坐姿，所以和 figure.glb 在同一个坐标里。
// 血管、神经、肠管和支气管是中心线加半径，这里做成封闭的细管。
//
// 每一个切口都是这具人体在那个位置的真实截面：页面打开时，在显卡上把每一刀「烘」成一张贴图，四步：
//   1 组织：每一类组织用绕数法判断这一刀上哪些点在它里面（和人体的外轮廓一样），后画的盖住先画的；
//     同时记下点所在的那一个结构（哪一块肌肉、哪一块骨头）和肌纤维在这一点的走向。
//   2 距离：每个点离最近的组织边界有多远（跳跃泛洪，JFA）。骨皮质的厚度、血管壁、肌肉之间的筋膜线、
//     器官的包膜和里面一圈圈等距的细线，都从这里来。
//   3 着色：组织、结构、纤维、距离，加上这一点在人体里的三维位置（三维的细胞纹理，所以相邻两刀是连续的），
//     画成颜色和一张起伏（alpha）。
//   4 页面上（figure.js 的切口着色器）：按起伏算出法线，用场景的主光照亮。
// 椅子的切口是实心的材料，不画任何生物结构。
import * as THREE from 'three';

export const TISSUE = { bone: 1, cartilage: 2, muscle: 3, dense: 4, grey: 5, white: 6, fluid: 7, heart: 8, lung: 9, organ: 10, hollow: 11, artery: 12, vein: 13, nerve: 14, eye: 15, tooth: 16, chamber: 17, fat: 18, chair: 19 };
// 画的先后：后画的盖住先画的（细小的、嵌在别的组织里的放在后面）
const ORDER = [3, 4, 10, 9, 11, 8, 17, 5, 6, 7, 15, 2, 1, 16, 13, 12, 14];

// ---------- 读入 ----------
export async function loadAnatomy(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('anatomy ' + res.status);
  const buf = await res.arrayBuffer();
  const dv = new DataView(buf);
  if (String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3)) !== 'ANAT') throw new Error('anatomy: not ANAT');
  const u32 = (o) => dv.getUint32(o, true);
  const nS = u32(8), nV = u32(12), nT = u32(16), nL = u32(20), nP = u32(24);
  const lo = [0, 1, 2].map((i) => dv.getFloat32(28 + i * 4, true)), hi = [0, 1, 2].map((i) => dv.getFloat32(40 + i * 4, true));
  let o = 52;
  const version = u32(4);
  let gut = null;
  if (version >= 2) { const g = [...Array(15)].map((_, i) => dv.getFloat32(52 + i * 4, true)); gut = { c: g.slice(0, 3), axes: g.slice(3, 12), r: g.slice(12, 15) }; o += 60; }
  const pad = (n) => n + ((4 - (n % 4)) % 4);
  const take = (Type, n) => { const a = new Type(buf.slice(o, o + n * Type.BYTES_PER_ELEMENT)); o += pad(n * Type.BYTES_PER_ELEMENT); return a; };
  const cls = take(Uint8Array, nS);
  const qv = take(Uint16Array, nV * 3), vs = take(Uint16Array, nV), fib = take(Int8Array, nV * 4), tri = take(Uint32Array, nT * 3);
  const lstart = take(Uint32Array, nL + 1), lsid = take(Uint16Array, nL), qp = take(Uint16Array, nP * 3), rad = take(Uint16Array, nP);
  const deq = (q, n) => { const P = new Float32Array(n * 3); for (let i = 0; i < n * 3; i++) P[i] = lo[i % 3] + (q[i] / 65535) * (hi[i % 3] - lo[i % 3]); return P; };
  const V = deq(qv, nV), LP = deq(qp, nP);
  return { ...buildGeometry({ cls, V, vs, fib, tri, lstart, lsid, LP, rad: Float32Array.from(rad, (r) => r * 1e-5) }), gut };
}

// 中心线 → 封闭的细管（两头封口，朝外）：粗的血管多几条边，毛细的只要四条
function tubes(lines) {
  const { lstart, lsid, LP, rad } = lines;
  const pos = [], sid = [], idx = [];
  const P = (i) => new THREE.Vector3(LP[i * 3], LP[i * 3 + 1], LP[i * 3 + 2]);
  const t = new THREE.Vector3(), n = new THREE.Vector3(), b = new THREE.Vector3(), tmp = new THREE.Vector3();
  for (let l = 0; l < lsid.length; l++) {
    const a = lstart[l], e = lstart[l + 1], cnt = e - a;
    if (cnt < 2) continue;
    let rmax = 0; for (let i = a; i < e; i++) rmax = Math.max(rmax, rad[i]);
    const sides = Math.max(4, Math.min(12, Math.round((2 * Math.PI * rmax) / 0.0016)));
    const base = pos.length / 3;
    n.set(0, 0, 0);
    for (let i = a; i < e; i++) {
      const p = P(i);
      t.copy(P(Math.min(e - 1, i + 1))).sub(P(Math.max(a, i - 1))).normalize();
      if (i === a) { n.set(Math.abs(t.y) < 0.9 ? 0 : 1, Math.abs(t.y) < 0.9 ? 1 : 0, 0); }
      n.sub(tmp.copy(t).multiplyScalar(n.dot(t))).normalize();         // 平行移动：环不会拧
      b.crossVectors(t, n);
      const r = Math.max(rad[i], 0.00025);
      for (let k = 0; k < sides; k++) {
        const ang = (k / sides) * Math.PI * 2, c = Math.cos(ang) * r, s = Math.sin(ang) * r;
        pos.push(p.x + n.x * c + b.x * s, p.y + n.y * c + b.y * s, p.z + n.z * c + b.z * s); sid.push(lsid[l]);
      }
    }
    for (let i = 0; i < cnt - 1; i++) for (let k = 0; k < sides; k++) {
      const k1 = (k + 1) % sides, v00 = base + i * sides + k, v01 = base + i * sides + k1, v10 = v00 + sides, v11 = v01 + sides;
      idx.push(v00, v10, v11, v00, v11, v01);
    }
    // 封口：两头各一个中心点
    for (const [i, flip] of [[a, true], [e - 1, false]]) {
      const c = pos.length / 3, p = P(i); pos.push(p.x, p.y, p.z); sid.push(lsid[l]);
      const ring = base + (i - a) * sides;
      for (let k = 0; k < sides; k++) { const k1 = (k + 1) % sides; flip ? idx.push(c, ring + k1, ring + k) : idx.push(c, ring + k, ring + k1); }
    }
  }
  return { pos, sid, idx };
}

function buildGeometry({ cls, V, vs, fib, tri, ...lines }) {
  const T = tubes(lines);
  const nV0 = V.length / 3, nV = nV0 + T.pos.length / 3;
  const P = new Float32Array(nV * 3); P.set(V); P.set(T.pos, nV0 * 3);
  const S = new Uint16Array(nV); S.set(vs); S.set(T.sid, nV0);
  const Fb = new Int8Array(nV * 4); Fb.set(fib);
  // 三角形按组织排好，每一类一段
  const all = new Uint32Array(tri.length + T.idx.length); all.set(tri); for (let i = 0; i < T.idx.length; i++) all[tri.length + i] = T.idx[i] + nV0;
  const nt = all.length / 3, key = new Uint8Array(nt);
  for (let t = 0; t < nt; t++) key[t] = cls[S[all[t * 3]]];
  const groups = {}, sorted = new Uint32Array(all.length); let w = 0;
  for (let c = 1; c <= 17; c++) {
    const start = w;
    for (let t = 0; t < nt; t++) if (key[t] === c) { sorted[w++] = all[t * 3]; sorted[w++] = all[t * 3 + 1]; sorted[w++] = all[t * 3 + 2]; }
    if (w > start) groups[c] = { start, count: w - start };
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(P, 3));
  geo.setAttribute('aSid', new THREE.BufferAttribute(Float32Array.from(S), 1));
  geo.setAttribute('aFib', new THREE.BufferAttribute(Fb, 4, true));
  geo.setIndex(new THREE.BufferAttribute(sorted, 1));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);
  return { geo, groups, tris: nt, cls };
}

// ---------- 切口的烘焙 ----------
const FULL_VS = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }';

// 每一类组织：数出这一刀以里有多少面是背对镜头的、多少是正对的（绕数）
const WIND_VS = 'varying float vX; void main(){ vX = position.x; gl_Position = projectionMatrix*modelViewMatrix*vec4(position, 1.); }';
const WIND_FS = 'uniform float uCut; varying float vX; void main(){ if (vX > uCut) discard; gl_FragColor = gl_FrontFacing ? vec4(0., 1./255., 0., 0.) : vec4(1./255., 0., 0., 0.); }';
// 人体和椅子的绕数（同一份人物几何，按种类挑）
const WINDFIG_VS = 'attribute float aKind; varying float vX, vK; void main(){ vX = position.x; vK = aKind; gl_Position = projectionMatrix*modelViewMatrix*vec4(position, 1.); }';
const WINDFIG_FS = 'uniform float uCut, uChair; varying float vX, vK; void main(){ if (vX > uCut) discard; if ((vK > 1.5) != (uChair > .5)) discard; gl_FragColor = gl_FrontFacing ? vec4(0., 1./255., 0., 0.) : vec4(1./255., 0., 0., 0.); }';
// 离这一刀最近的那张背面：点在哪一个结构里，肌纤维朝哪边
const ID_VS = `attribute float aSid; attribute vec4 aFib; varying float vX, vS; varying vec3 vF;
  void main(){ vX = position.x; vS = aSid; vF = aFib.xyz; gl_Position = projectionMatrix*modelViewMatrix*vec4(position, 1.); }`;
const ID_FS = `uniform float uCut; varying float vX, vS; varying vec3 vF;
  void main(){ if (vX > uCut) discard;
    float h = (mod(floor(vS + .5)*37., 251.) + 2.)/255.;            // 结构的编号（8 位就够分出相邻的两块）
    float l = length(vF), ang = 0., obl = 0.;
    // 贴图里向右是 -Z、向上是 +Y；纤维没有方向，折到 0…π
    if (l > .2) { vec3 f = vF/l; ang = atan(f.y, -f.z); if (ang < 0.) ang += 3.14159265; obl = abs(f.x); }
    gl_FragColor = vec4(h, l > .2 ? 1. : 0., ang/3.14159265, obl); }`;
// 合成：在这一类里面的点，写上类别、结构、纤维
const COMP_FS = `uniform sampler2D uW, uI; uniform float uCls, uUseId; varying vec2 vUv;
  void main(){ vec4 w = texture2D(uW, vUv); if (w.r <= w.g + .5/255.) discard;
    vec4 i = texture2D(uI, vUv);
    gl_FragColor = uUseId > .5 ? vec4(uCls/255., i.r, i.b, i.g > .5 ? max(i.a, .002) : 0.) : vec4(uCls/255., 1./255., 0., 0.); }`;
// 距离：边界上的点做种子，跳跃泛洪。坐标拆进 RGBA8 的两对通道里（不需要浮点贴图）
const JFA_GLSL = /* glsl */ `
  vec2 dec(vec4 c){ return vec2(c.r*255.*256. + c.g*255., c.b*255.*256. + c.a*255.); }
  vec4 enc(vec2 p){ return vec4(floor(p.x/256.)/255., mod(p.x, 256.)/255., floor(p.y/256.)/255., mod(p.y, 256.)/255.); }`;
// 结构编号的众数滤波：重叠的肌肉在这一刀上会留下细碎的三角形碎片，按 3×3 里出现最多的编号收拾掉
const MODE_FS = `uniform sampler2D uL; uniform float uTx; varying vec2 vUv;
  void main(){ vec4 c = texture2D(uL, vUv); vec4 best = c; float bn = 0.;
    for (int i = 0; i < 9; i++) { vec4 a = texture2D(uL, vUv + vec2(float(i - (i/3)*3 - 1), float(i/3 - 1))*uTx*1.5);
      if (abs(a.r - c.r) > .5/255.) continue; float n = 0.;
      for (int j = 0; j < 9; j++) { vec4 b = texture2D(uL, vUv + vec2(float(j - (j/3)*3 - 1), float(j/3 - 1))*uTx*1.5); n += step(abs(b.r - a.r) + abs(b.g - a.g), .5/255.); }
      if (n > bn) { bn = n; best = a; } }
    gl_FragColor = vec4(c.r, best.g, c.ba); }`;
const JFA_INIT_FS = `uniform sampler2D uL; uniform float uTx; varying vec2 vUv; ${JFA_GLSL}
  void main(){ vec4 c = texture2D(uL, vUv); vec2 k = c.rg;
    bool edge = false;
    for (int i = 0; i < 4; i++) { vec2 o = i == 0 ? vec2(uTx, 0.) : i == 1 ? vec2(-uTx, 0.) : i == 2 ? vec2(0., uTx) : vec2(0., -uTx);
      vec2 n = texture2D(uL, vUv + o).rg; if (abs(n.x - k.x) > .5/255. || abs(n.y - k.y) > .5/255.) edge = true; }
    gl_FragColor = edge ? enc(floor(gl_FragCoord.xy)) : vec4(1.); }`;
const JFA_STEP_FS = `uniform sampler2D uJ; uniform float uTx, uStep; varying vec2 vUv; ${JFA_GLSL}
  void main(){ vec2 me = floor(gl_FragCoord.xy); vec2 best = vec2(-1.); float bd = 1e9;
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec4 c = texture2D(uJ, vUv + vec2(float(x), float(y))*uStep*uTx);
      if (c.r > .999 && c.g > .999) continue;
      vec2 s = dec(c); float d = dot(s - me, s - me); if (d < bd) { bd = d; best = s; } }
    gl_FragColor = best.x < 0. ? vec4(1.) : enc(best); }`;

// 着色：每一类组织一种画法。颜色压在低饱和的灰绿、冷白、石墨里；虚拟的痕迹（多边形的细胞、等距线）只占很小的一点
const PAINT_FS = /* glsl */ `
  uniform sampler2D uL, uJ; uniform float uTx, uMmPx, uHalf, uCutX, uCy, uCz, uSeed;
  uniform float uFibK, uCellK, uIsoK, uJadeK, uFatK, uBoneK, uVarK, uWallK, uGutK; uniform vec3 uGutC, uGutR; uniform mat3 uGutA;
  varying vec2 vUv;
  ${JFA_GLSL}
  vec3 h33(vec3 p){ p = fract(p*vec3(.1031,.1030,.0973)); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx)*p.zyx); }
  float h13(vec3 p){ return h33(p).x; }
  float vn3(vec3 p){ vec3 i = floor(p), f = fract(p); f = f*f*(3. - 2.*f);
    return mix(mix(mix(h13(i), h13(i + vec3(1,0,0)), f.x), mix(h13(i + vec3(0,1,0)), h13(i + vec3(1,1,0)), f.x), f.y),
               mix(mix(h13(i + vec3(0,0,1)), h13(i + vec3(1,0,1)), f.x), mix(h13(i + vec3(0,1,1)), h13(i + vec3(1,1,1)), f.x), f.y), f.z); }
  float fbm3(vec3 p){ return .55*vn3(p) + .3*vn3(p*2.03 + 7.1) + .15*vn3(p*4.11 + 3.3); }
  // 三维的细胞（Worley）：x 最近的距离，y 第二近，z 细胞的编号
  vec3 cells(vec3 p){ vec3 i = floor(p), f = fract(p); float d1 = 9., d2 = 9., id = 0.;
    for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec3 g = vec3(float(x), float(y), float(z)), o = h33(i + g), r = g + o*.85 - f; float d = dot(r, r);
      if (d < d1) { d2 = d1; d1 = d; id = h13(i + g + 17.); } else if (d < d2) d2 = d; }
    return vec3(sqrt(d1), sqrt(d2), id); }
  // 一条宽 w（单位：贴图像素）的线在这个像素里占多少
  float line(float d, float w){ return 1. - smoothstep(w*.5, w*.5 + 1., d); }
  vec3 jadeOf(vec3 c){ float l = dot(c, vec3(.3,.5,.2)); return mix(c, l*vec3(.78,1.06,.96), uJadeK); }

  void main(){
    vec4 L = texture2D(uL, vUv);
    float cls = floor(L.r*255. + .5);
    if (cls < .5) { gl_FragColor = vec4(0.); return; }
    float hs = L.g, ang = L.b*3.14159265, obl = L.a; bool hasFib = L.a > .001;
    vec2 me = floor(gl_FragCoord.xy);
    vec4 jc = texture2D(uJ, vUv);
    vec2 seed = (jc.r > .999 && jc.g > .999) ? me + 999. : dec(jc);
    float dpx = length(seed - me), dmm = dpx*uMmPx;                 // 离组织边界多远（贴图像素、毫米）
    vec2 away = dpx > .5 ? (me - seed)/dpx : vec2(0., 1.), tang = vec2(-away.y, away.x);
    vec3 p = vec3(uCutX, uCy + (vUv.y - .5)*2.*uHalf, uCz - (vUv.x - .5)*2.*uHalf)*1000.;   // 这一点在人体里的位置（毫米）
    vec2 q = (vUv - .5)*2.*uHalf*1000.;                                                     // 切口平面上的毫米（向右 -Z，向上 +Y）
    float var = (h13(vec3(hs*251., 3., 7.)) - .5)*uVarK;            // 每个结构一点自己的深浅
    vec3 col; float h = .5;
    float rim = line(dpx, 1.2);                                      // 结构的边：一条细线

    if (cls > 18.5) {
      // 椅子：实心的材料。磨过的金属一样的细纹，没有任何生物结构
      float brush = vn3(vec3(q.x*.08, q.y*3.2, 1.)) - .5;
      col = vec3(.026,.03,.029)*(1. + .25*brush) + vec3(.22,.3,.27)*rim*.6;
      h = .5;
    } else if (cls > 17.5) {
      // 皮下：脂肪和疏松结缔组织。大一些的细胞，隔膜是很淡的线
      vec3 c = cells(p/5.5);
      float sept = line((c.y - c.x)*5.5/uMmPx, .7);
      col = vec3(.011,.015,.014)*(1. + .25*(fbm3(p*.08) - .5))*uFatK + vec3(.08,.11,.1)*sept*.12*uCellK;
      // 外面一层真皮：贴着人体轮廓的一条略亮的带（最近的边界外面是人体以外，才算）
      float out_ = texture2D(uL, (seed - away*1.5 + .5)*uTx).r;
      col = mix(col, vec3(.05,.066,.062), (1. - smoothstep(.8, 1.6, dmm))*.9*step(out_, .5/255.));
      h = .3 + .05*smoothstep(0., .5, c.y - c.x);
      // 腹腔里：一圈圈挤在一起的肠管。三维的细胞，每一格是一段肠的断面：壁、腔，格与格之间是一薄层系膜
      vec3 g = (uGutA*(p*.001 - uGutC))/uGutR; float gr = length(g);
      if (uGutK > 0. && gr < 1.) {
        vec3 pg = p/vec3(19., 23., 17.);                             // 肠管略长的断面
        vec3 cg = cells(pg + fbm3(p*.03)*.6);
        float inner = (cg.y - cg.x)*19.;                              // 离系膜多远（毫米）
        float shrink = smoothstep(1., .72, gr);
        float body = smoothstep(1.4, 2.6, inner)*smoothstep(1.5, 3.5, dmm)*shrink*uGutK;
        float wallG = 1. - smoothstep(1.6, 2.8, inner - 1.8);
        float circ = .5 + .5*sin(inner*2.6 + fbm3(p*.25)*4.);
        vec3 wcol = vec3(.13,.165,.152)*(.85 + .3*circ)*(1. + (cg.z - .5)*.3);
        vec3 lum = vec3(.012,.02,.018) + vec3(.03,.04,.037)*fbm3(p*.2 + cg.z*9.)*.7;
        col = mix(col, mix(lum, wcol, wallG), body);
        h = mix(h, mix(.28, .54, wallG), body);
      }
    } else if (cls < 1.5) {
      // 骨：外面一圈致密的骨皮质，里面是骨小梁的网，网眼里是骨髓
      float cort = 1. - smoothstep(1.3, 2.1, dmm);
      vec3 c = cells(p/3.6);
      float strut = line((c.y - c.x)*3.6/uMmPx, .7 + 1.3*fbm3(p*.2));
      vec3 marrow = vec3(.025,.034,.031) + vec3(.025,.03,.028)*fbm3(p*.35);
      vec3 spong = mix(marrow, vec3(.23,.28,.26), strut*.9);
      float lam = .5 + .5*sin(dmm*6.2832/.42);                        // 皮质里一层层的骨板
      vec3 cortC = vec3(.4,.445,.425)*(.93 + .07*lam);
      col = mix(spong, cortC, cort)*uBoneK*(1. + var*.3);
      h = mix(.42 + .22*strut, .8, cort);
    } else if (cls < 2.5) {
      // 软骨：半透明一样的浅色，里面很小的软骨细胞
      vec3 c = cells(p/1.3);
      col = vec3(.2,.29,.27)*(1. + .1*fbm3(p*.3)) - vec3(.08,.1,.1)*(1. - smoothstep(.0, .3, c.x))*.7*uCellK;
      h = .6;
    } else if (cls < 3.5 || cls > 7.5 && cls < 8.5) {
      // 肌肉（心肌也是）：顺着纤维的细纹。纤维躺在切面里是长纹，垂直于切面是一个个肌束的断面
      float a = hasFib ? ang : atan(tang.y, -tang.x);                 // 心肌没有记纤维：顺着壁走
      float o = hasFib ? obl : .15;
      vec2 r = vec2(cos(a)*q.x + sin(a)*q.y, -sin(a)*q.x + cos(a)*q.y);
      float stretch = mix(9., 1.2, smoothstep(.35, .95, o));
      vec3 c = cells(vec3(r.x/stretch, r.y, p.x*.2 + uSeed)/2.8);     // 肌束
      float bundle = line((c.y - c.x)*2.8/uMmPx, 1.);
      float fib = vn3(vec3(r.x*.09/stretch, r.y*.75, c.z*40.));       // 束里面的纤维
      vec3 base = cls < 3.5 ? vec3(.095,.125,.115) : vec3(.085,.11,.1);
      col = base*(1. + var + .6*uFibK*(fib - .5) + .18*(c.z - .5)) - base*bundle*.4*uFibK;
      col += vec3(.3,.38,.35)*rim*.5*uWallK;                        // 两块肌肉之间的筋膜：一条冷白的细线
      h = .55 + .04*uFibK*(fib - .5) - .05*bundle;
    } else if (cls < 4.5) {
      // 致密结缔组织：肌腱、韧带、脑膜。浅、平、很细的平行纹
      float s = vn3(vec3(q*.9, p.x*.5));
      col = vec3(.22,.26,.245)*(.94 + .12*s);
      h = .62;
    } else if (cls < 5.5) {
      // 灰质：中灰，很密的细点（神经元）
      vec3 c = cells(p/1.5);
      col = vec3(.14,.165,.155)*(1. + var*.5 + .12*(fbm3(p*.2) - .5)) + vec3(.22,.29,.26)*(1. - smoothstep(.0, .16, c.x))*.45*uCellK;
      h = .5;
    } else if (cls < 6.5) {
      // 白质：冷白，顺着纤维束隐约的流线
      float f = fbm3(vec3(p.x*.25, p.y*.25, p.z*.25) + fbm3(p*.12)*3.);
      col = vec3(.32,.36,.345)*(.9 + .14*f);
      h = .54;
    } else if (cls < 7.5) {
      // 脑室和脑脊液：深的青色，像一层很深的玻璃
      col = vec3(.008,.03,.026) + vec3(.02,.05,.045)*(1. - smoothstep(0., 1.4, dmm));
      h = .22;
    } else if (cls < 9.5) {
      // 肺：一个个肺泡，壁很薄
      vec3 c = cells(p/2.2);
      float wall = line((c.y - c.x)*2.2/uMmPx, 1.1);
      vec3 c2 = cells(p/6.5);                                         // 肺小叶：大一圈的隔
      float lob = line((c2.y - c2.x)*6.5/uMmPx, 1.4);
      col = mix(vec3(.01,.016,.015), vec3(.15,.195,.18), max(wall*.6, lob*.85)*uCellK) + vec3(.02,.028,.026)*fbm3(p*.12);
      h = .36 + .14*wall;
    } else if (cls < 10.5) {
      // 实质器官（肝、脾、肾、腺体、淋巴结）：小叶。多边形的细胞，中间一个小点
      vec3 c = cells(p/3.);
      float edge = line((c.y - c.x)*3./uMmPx, 1.);
      float core = 1. - smoothstep(.0, .12, c.x);
      vec3 base = vec3(.105,.13,.12)*(1. + var*1.4);
      col = base*(1. - .45*edge*uCellK) + vec3(.2,.25,.23)*core*.5*uCellK + base*.15*(fbm3(p*.3) - .5);
      h = .52 + .02*core - .04*edge;
    } else if (cls < 11.5) {
      // 空腔器官（胃肠、气道、膀胱）：一层壁，里面是腔。壁里一圈圈顺着走的平滑肌
      float wall = 1. - smoothstep(1.6, 2.6, dmm*uWallK);
      float circ = .5 + .5*sin(dot(q, away)*2.2 + fbm3(p*.3)*3.);
      vec3 w = vec3(.17,.21,.195)*(.85 + .3*circ);
      vec3 lumen = vec3(.01,.018,.016) + vec3(.03,.04,.037)*fbm3(p*.25)*.6;
      col = mix(lumen, w, wall);
      h = mix(.25, .55, wall);
    } else if (cls < 13.5) {
      // 动脉、静脉：壁和腔。动脉壁厚，静脉壁薄
      float wt = cls < 12.5 ? .75 : .4;
      float wall = 1. - smoothstep(wt, wt + .5, dmm*uWallK);
      vec3 w = cls < 12.5 ? vec3(.3,.35,.33) : vec3(.18,.22,.205);
      col = mix(vec3(.012,.04,.034), w, wall);
      h = mix(.3, .64, wall);
    } else if (cls < 14.5) {
      // 神经：一束细小的神经纤维束，断面是一个个亮点
      vec3 c = cells(p/.9);
      col = vec3(.2,.24,.225) + vec3(.2,.24,.225)*(1. - smoothstep(.0, .35, c.x))*.6;
      h = .62;
    } else if (cls < 15.5) {
      // 眼和内耳：深的、透明一样的
      col = vec3(.02,.045,.04) + vec3(.4,.48,.45)*rim*.6;
      h = .3;
    } else if (cls < 16.5) {
      col = vec3(.42,.46,.44); h = .82;                                // 牙
    } else {
      // 心腔：几乎是黑的，靠一条壁读出来
      col = vec3(.005,.012,.011) + vec3(.02,.04,.036)*fbm3(p*.15);
      h = .2;
    }
    // 计算的痕迹：器官、脑、肌肉里面一圈圈离边界等距的细线，像地形图。很淡
    if (cls > 2.5 && cls < 11.5) {
      float iso = abs(fract(dmm/2.4 + .5) - .5)*2.4/uMmPx;
      col += vec3(.35,.55,.48)*line(iso, .8)*smoothstep(1.4, 3., dmm)*.05*uIsoK;
    }
    // 不同的组织之间：边界压下去一点，像雕出来的
    h -= .07*(1. - smoothstep(0., 1.5, dpx))*step(cls, 18.5);
    h += .14*smoothstep(0., 5., dmm)*step(cls, 17.5);
    col = cls > 18.5 ? col : jadeOf(col);
    gl_FragColor = vec4(max(col, 0.), clamp(h, 0., 1.));
  }`;

// renderer：烘焙用的同一个渲染器；fig：人物（绕数用）；anat：loadAnatomy 的结果
// 返回 bake(x, target)：把 x 处那一刀画进 target（S×S，RGBA8，带 mipmap）；params：着色用的滑块
export function makeSectionBaker(renderer, { fig, anat, S, half, cy, cz }) {
  const rt = (depth = false) => new THREE.WebGLRenderTarget(S, S, { depthBuffer: depth, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
  const rtW = rt(), rtI = rt(true), rtL = rt(), rtJ = [rt(), rt()];
  const cam = new THREE.OrthographicCamera(-half, half, half, -half, 0.01, 10);
  const add = { transparent: true, depthTest: false, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendEquation: THREE.AddEquation, side: THREE.DoubleSide };
  const windMat = new THREE.ShaderMaterial({ ...add, uniforms: { uCut: { value: 0 } }, vertexShader: WIND_VS, fragmentShader: WIND_FS });
  const windFig = new THREE.ShaderMaterial({ ...add, uniforms: { uCut: { value: 0 }, uChair: { value: 0 } }, vertexShader: WINDFIG_VS, fragmentShader: WINDFIG_FS });
  const idMat = new THREE.ShaderMaterial({ side: THREE.BackSide, uniforms: { uCut: { value: 0 } }, vertexShader: ID_VS, fragmentShader: ID_FS });
  const full = (fs, uniforms) => new THREE.ShaderMaterial({ vertexShader: FULL_VS, fragmentShader: fs, uniforms, depthTest: false, depthWrite: false });
  const comp = full(COMP_FS, { uW: { value: rtW.texture }, uI: { value: rtI.texture }, uCls: { value: 0 }, uUseId: { value: 1 } });
  const jInit = full(JFA_INIT_FS, { uL: { value: null }, uTx: { value: 1 / S } });
  const jStep = full(JFA_STEP_FS, { uJ: { value: null }, uTx: { value: 1 / S }, uStep: { value: 1 } });
  const params = { uFibK: { value: 1 }, uCellK: { value: 1 }, uIsoK: { value: 1 }, uJadeK: { value: 0.55 }, uFatK: { value: 1 }, uBoneK: { value: 1 }, uVarK: { value: 0.18 }, uWallK: { value: 1 }, uGutK: { value: 1 } };
  const gutU = anat.gut ? { uGutC: { value: new THREE.Vector3(...anat.gut.c) }, uGutR: { value: new THREE.Vector3(...anat.gut.r) }, uGutA: { value: new THREE.Matrix3().set(...anat.gut.axes) } }
    : { uGutC: { value: new THREE.Vector3() }, uGutR: { value: new THREE.Vector3(1e-6, 1e-6, 1e-6) }, uGutA: { value: new THREE.Matrix3() } };   // 没有腹腔的数据：哪里都不画
  const rtM = rt();
  const mode = full(MODE_FS, { uL: { value: rtL.texture }, uTx: { value: 1 / S } });
  const paint = full(PAINT_FS, { uL: { value: null }, uJ: { value: null }, uTx: { value: 1 / S }, uMmPx: { value: (half * 2 * 1000) / S }, uHalf: { value: half }, uCutX: { value: 0 }, uCy: { value: cy }, uCz: { value: cz }, uSeed: { value: 0 }, ...params, ...gutU });
  jInit.uniforms.uL.value = rtM.texture; paint.uniforms.uL.value = rtM.texture;
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)); quad.frustumCulled = false;
  const qScene = new THREE.Scene(); qScene.add(quad);
  const aMesh = new THREE.Mesh(anat.geo, windMat); aMesh.frustumCulled = false;
  const fMesh = new THREE.Mesh(fig.geo, windFig); fMesh.frustumCulled = false;
  const aScene = new THREE.Scene(); aScene.add(aMesh);
  const fScene = new THREE.Scene(); fScene.add(fMesh);
  const pass = (mat, target, clear = false) => { quad.material = mat; renderer.setRenderTarget(target); if (clear) renderer.clear(); renderer.render(qScene, cam); };

  function bake(x, target, seed = 0) {
    const prev = renderer.getRenderTarget(), cc = renderer.getClearColor(new THREE.Color()), ca = renderer.getClearAlpha(), ac = renderer.autoClear;
    renderer.autoClear = false; renderer.setClearColor(0x000000, 0);
    cam.position.set(x + 5, cy, cz); cam.lookAt(x, cy, cz); cam.updateMatrixWorld();
    renderer.setRenderTarget(rtL); renderer.clear();
    // 1 组织：椅子、人体（皮下）、然后每一类组织
    windFig.uniforms.uCut.value = x;
    for (const [chair, cls] of [[1, TISSUE.chair], [0, TISSUE.fat]]) {
      windFig.uniforms.uChair.value = chair;
      renderer.setRenderTarget(rtW); renderer.clear(); renderer.render(fScene, cam);
      comp.uniforms.uCls.value = cls; comp.uniforms.uUseId.value = 0; pass(comp, rtL);
    }
    windMat.uniforms.uCut.value = idMat.uniforms.uCut.value = x;
    for (const c of ORDER) {
      const g = anat.groups[c]; if (!g) continue;
      anat.geo.setDrawRange(g.start, g.count);
      aMesh.material = windMat; renderer.setRenderTarget(rtW); renderer.clear(); renderer.render(aScene, cam);
      aMesh.material = idMat; renderer.setRenderTarget(rtI); renderer.clear(true, true, false); renderer.render(aScene, cam);
      comp.uniforms.uCls.value = c; comp.uniforms.uUseId.value = 1; pass(comp, rtL);
    }
    anat.geo.setDrawRange(0, Infinity);
    pass(mode, rtM, true);
    // 2 距离
    pass(jInit, rtJ[0], true);
    let k = 0;
    for (let step = 64; step >= 1; step >>= 1) { jStep.uniforms.uJ.value = rtJ[k].texture; jStep.uniforms.uStep.value = step; pass(jStep, rtJ[1 - k], true); k = 1 - k; }
    // 3 着色
    paint.uniforms.uJ.value = rtJ[k].texture; paint.uniforms.uCutX.value = x; paint.uniforms.uSeed.value = seed;
    pass(paint, target, true);
    renderer.setRenderTarget(prev); renderer.setClearColor(cc, ca); renderer.autoClear = ac;
  }
  return {
    bake, params,
    target: () => new THREE.WebGLRenderTarget(S, S, { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, anisotropy: 4 }),
    dispose() { [rtW, rtI, rtL, rtM, ...rtJ].forEach((r) => r.dispose()); [windMat, windFig, idMat, comp, jInit, jStep, paint].forEach((m) => m.dispose()); },
  };
}
