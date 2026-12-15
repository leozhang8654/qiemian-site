// 显微镜的显示屏：屏幕上的东西先画进一张离屏贴图，再由屏幕这块板子显示出来。
//   1 扫描：切片的截面（就是切口上那一张，anatomy.js 烘的）放大到看得见组织的倍数，先粗后细一行行扫出来；
//   2 重组：图像缩回成下一页里那张标本图，图上亮的地方散成一群点，飞到下一页的字行上，排成页面的骨架；
//   3 之后真实的页面（main.js 里的 iframe，用 matrix3d 贴在屏幕上）盖在骨架上面。
// 贴图里的颜色按「眼睛最后看到的样子」存；屏幕的着色器把色调映射反算掉，这样它和盖上来的真实页面明暗接得上。
import * as THREE from 'three';
import { GLSL_NOISE } from './citymat.js';

export const FOV_END = 30;        // 进屏的最后一刻，镜头的视野角
const MARGIN = 26;                // 页面四周留给边框的一圈（米）
const QUAD_VS = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }';

const MICRO_FS = /* glsl */ `
  uniform sampler2D uSec, uMask; uniform float uScan, uReorg, uTime, uAspect, uHas, uMarks; uniform vec4 uZoom, uHero;
  varying vec2 vUv;
  ${GLSL_NOISE}
  vec2 cellHash(vec2 p){ return fract(sin(vec2(dot(p, vec2(127.1,311.7)), dot(p, vec2(269.5,183.3))))*43758.5453); }
  // 细胞：到最近两个核的距离之差，就是细胞壁
  float cells(vec2 p){ vec2 i = floor(p), f = fract(p); float a = 9., b = 9.;
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 g = vec2(float(x), float(y)); float d = length(g + cellHash(i + g) - f); if (d < a) { b = a; a = d; } else if (d < b) b = d; }
    return b - a; }
  vec3 look(vec2 suv, float e, float px){
    vec4 t = texture2D(uSec, suv); vec4 m = texture2D(uMask, suv); float ins = step(.5, max(m.r, m.g));
    if (suv.x < 0. || suv.x > 1. || suv.y < 0. || suv.y > 1.) ins = 0.;
    float L = dot(t.rgb, vec3(.3,.55,.15));
    // 扫描电镜的图是靠地形明暗读的：起伏朝着探测器的一侧亮
    float o = 1.5/2048.;
    float hx = texture2D(uSec, suv + vec2(o, 0.)).a - texture2D(uSec, suv - vec2(o, 0.)).a, hy = texture2D(uSec, suv + vec2(0., o)).a - texture2D(uSec, suv - vec2(0., o)).a;
    float topo = clamp(.5 + (hx*.8 + hy)*2.6, 0., 1.);
    float fine = smoothstep(.0016, .0004, px);                     // 放得够大才看得见细胞
    float c = cells(suv*520.), wall = 1. - smoothstep(.02, .1, c);
    float g = clamp(pow(L*3.1, .78)*(.55 + .7*topo), 0., 1.);
    g = mix(g, g*(.8 + .3*smoothstep(.0, .5, c)) + wall*.1*(.3 + L*2.), fine*uHas);
    g = mix(g, .16 + .1*m.g, 1. - uHas);                            // 没有解剖数据时：只有轮廓
    vec3 micro = mix(vec3(.012,.028,.026), vec3(.86,.97,.93), g)*ins + vec3(.004,.009,.008);
    vec3 plain = (t.rgb*1.5 + vec3(.004,.008,.007))*ins;            // 下一页里那张图：切口本来的颜色
    return mix(micro, mix(plain, micro, 1. - uHas), e);
  }
  void main(){
    float e = uReorg*uReorg*(3. - 2.*uReorg);
    vec4 rc = mix(vec4(0., 0., 1., 1.), uHero, e);
    vec2 size = rc.zw - rc.xy, p = (vUv - rc.xy)/size;
    vec3 col = vec3(.004,.008,.008);
    if (p.x >= 0. && p.x <= 1. && p.y >= 0. && p.y <= 1.) {
      float asp = size.x*uAspect/size.y;
      vec2 zoomUV = uZoom.xy + (p - .5)*vec2(uZoom.z*asp, uZoom.z);
      vec2 wholeUV = (p - .5)*vec2(max(asp, 1.), max(1./asp, 1.)) + .5;
      vec2 suv = mix(zoomUV, wholeUV, e);
      float px = mix(uZoom.z, max(1./asp, 1.), e)/(size.y*720.);   // 屏幕上一个像素等于截面上多大
      // 先粗扫一遍（方块），再细扫一遍；扫描线自上而下
      float c1 = clamp(uScan/.3, 0., 1.), c2 = clamp((uScan - .3)/.7, 0., 1.), yT = 1. - p.y;
      vec2 blk = vec2(64.*asp, 64.); vec2 cuv = uZoom.xy + (floor((p - .5)*blk)/blk + .5/blk)*vec2(uZoom.z*asp, uZoom.z);
      vec3 coarse = look(cuv, 0., 1.)*.55, sharp = look(suv, e, px);
      vec3 img = yT < c2 ? sharp : yT < c1 ? coarse : vec3(.004,.008,.008);
      float front = exp(-abs(yT - c2)*size.y*240.)*step(.001, c2)*step(c2, .999) + .6*exp(-abs(yT - c1)*size.y*120.)*step(.001, c1)*step(c1, .999);
      img += vec3(.7,1.,.9)*front*.45;
      img += (h21(gl_FragCoord.xy + fract(uTime)*71.) - .5)*.035*(1. - e)*step(yT, c1);   // 散粒噪声
      col = img;
      // 一根比例尺和四个角标，重组时退掉
      float mk = (1. - e)*uMarks*step(.999, c1);
      vec2 d = min(p, 1. - p)*size*vec2(uAspect, 1.);
      float corner = step(d.x, .06)*step(d.y, .06)*(step(abs(d.x - .03), .0012) + step(abs(d.y - .03), .0012));
      float bar = step(abs(p.y - .075), .0016/size.y)*step(.05, p.x)*step(p.x, .17) + step(abs(p.y - .075), .008/size.y)*(step(abs(p.x - .05), .0009) + step(abs(p.x - .17), .0009));
      col += vec3(.55,.9,.78)*min(1., corner + bar)*mk*.7;
    }
    gl_FragColor = vec4(col, 1.);
  }`;

const DOT_VS = /* glsl */ `
  attribute vec2 aA, aB; attribute float aS; uniform float uReorg, uSize; varying float vA;
  void main(){
    float t = clamp(uReorg*1.5 - aS*.5, 0., 1.); t = t*t*(3. - 2.*t);
    vec2 p = mix(aA, aB, t);
    p += vec2(sin(aS*41. + t*2.6), cos(aS*29. + t*3.1))*.035*sin(t*3.14159);     // 路上绕一点弯，不走直线
    vA = smoothstep(0., .12, uReorg)*(.34 + .5*sin(t*3.14159));
    gl_Position = vec4(p*2. - 1., 0., 1.); gl_PointSize = uSize*(.8 + 1.2*sin(t*3.14159));
  }`;
const DOT_FS = /* glsl */ `varying float vA; void main(){ vec2 d = gl_PointCoord - .5; float a = smoothstep(.5, .12, length(d))*vA; gl_FragColor = vec4(vec3(.82,.98,.93)*a, a); }`;

const PANEL_VS = 'varying vec2 vUv; varying vec3 vW, vN; void main(){ vUv = uv; vec4 w = modelMatrix*vec4(position, 1.); vW = w.xyz; vN = normalize(mat3(modelMatrix)*normal); gl_Position = projectionMatrix*viewMatrix*w; }';
const PANEL_FS = /* glsl */ `
  uniform sampler2D uTex; uniform vec4 uRect; uniform float uOn, uBright, uExpo, uTime, uStandby, uGlass; uniform vec3 uKey, uSkyHor, uSkyGlow;
  varying vec2 vUv; varying vec3 vW, vN;
  // ACES 的反函数（逐通道）：让贴图里的颜色经过后期以后还是原来的样子
  vec3 unTone(vec3 y){ y = clamp(y, 0., .985); vec3 a = 1. - .983729*y, b = .0245786 - .432951*y, c = -(.000090537 + .238081*y); return (-b + sqrt(max(b*b - 4.*a*c, 0.)))/(2.*a); }
  void main(){
    vec2 p = (vUv - uRect.xy)/(uRect.zw - uRect.xy);
    vec3 c = vec3(0.);
    if (p.x >= 0. && p.x <= 1. && p.y >= 0. && p.y <= 1.) c = texture2D(uTex, p).rgb*uOn;
    // 待机：屏幕中间一道很淡、缓慢呼吸的线
    float sb = uStandby*(1. - uOn)*exp(-abs(vUv.y - .5)*700.)*smoothstep(.3, .42, vUv.x)*smoothstep(.7, .58, vUv.x)*(.55 + .45*sin(uTime*.9));
    c += vec3(.4,.85,.7)*sb;
    vec3 lin = unTone(pow(c, vec3(2.2)))*.6/max(uExpo, .05)*uBright;
    // 玻璃：斜着看时映出一点天色，正对时什么都没有
    vec3 V = normalize(cameraPosition - vW), N = normalize(vN); float F = pow(1. - abs(dot(N, V)), 5.);
    vec3 R = reflect(-V, N);
    lin += ((uSkyHor + uSkyGlow)*1.2*exp(-abs(R.y)*5.) + vec3(.9,1.,.95)*pow(max(dot(R, uKey), 0.), 90.)*.5)*F*uGlass;
    gl_FragColor = vec4(lin, 1.);
  }`;

export function makeScreen(renderer, { meta, sky, key, low = false }) {
  const S = meta.screen, C = new THREE.Vector3(...S.c), R = new THREE.Vector3(...S.r), Uv = new THREE.Vector3(...S.u), N = new THREE.Vector3(...S.n);
  const H = low ? 540 : 720, COUNT = low ? 14000 : 34000;
  const rt = new THREE.WebGLRenderTarget(Math.round(H * 16 / 9), H, { depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
  const blank = new THREE.DataTexture(new Uint8Array([20, 40, 36, 128]), 1, 1); blank.needsUpdate = true;
  const white = new THREE.DataTexture(new Uint8Array([255, 0, 0, 255]), 1, 1); white.needsUpdate = true;
  const mU = { uSec: { value: blank }, uMask: { value: white }, uScan: { value: 0 }, uReorg: { value: 0 }, uTime: { value: 0 }, uAspect: { value: 16 / 9 }, uHas: { value: 0 }, uMarks: { value: 1 },
    uZoom: { value: new THREE.Vector4(.5, .5, .2, 0) }, uHero: { value: new THREE.Vector4(.56, .2, .92, .84) } };
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), scene = new THREE.Scene();
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ vertexShader: QUAD_VS, fragmentShader: MICRO_FS, uniforms: mU, depthTest: false, depthWrite: false }));
  quad.frustumCulled = false; scene.add(quad);
  // 点
  const A = new Float32Array(COUNT * 2), B = new Float32Array(COUNT * 2), Sd = new Float32Array(COUNT), dotGeo = new THREE.BufferGeometry();
  for (let i = 0; i < COUNT; i++) { A[i * 2] = B[i * 2] = Math.random(); A[i * 2 + 1] = B[i * 2 + 1] = Math.random(); Sd[i] = Math.random(); }
  dotGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(COUNT * 3), 3));
  dotGeo.setAttribute('aA', new THREE.BufferAttribute(A, 2)); dotGeo.setAttribute('aB', new THREE.BufferAttribute(B, 2)); dotGeo.setAttribute('aS', new THREE.BufferAttribute(Sd, 1));
  const dU = { uReorg: mU.uReorg, uSize: { value: 2 } };
  const dots = new THREE.Points(dotGeo, new THREE.ShaderMaterial({ vertexShader: DOT_VS, fragmentShader: DOT_FS, uniforms: dU, transparent: true, depthTest: false, depthWrite: false,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor }));
  dots.frustumCulled = false; dots.renderOrder = 2; scene.add(dots);

  // 屏幕这块板：整块玻璃是 S.w × S.h；页面按窗口的宽高比放在正中
  const pU = { uTex: { value: rt.texture }, uRect: { value: new THREE.Vector4(0, 0, 1, 1) }, uOn: { value: 0 }, uBright: { value: 1 }, uExpo: { value: 1 }, uTime: mU.uTime, uStandby: { value: 1 }, uGlass: { value: 1 },
    uKey: key, uSkyHor: sky.uSkyHor, uSkyGlow: sky.uSkyGlow };
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(S.w - 16, S.h - 16), new THREE.ShaderMaterial({ vertexShader: PANEL_VS, fragmentShader: PANEL_FS, uniforms: pU }));
  mesh.matrixAutoUpdate = false; mesh.matrix.makeBasis(R, Uv, N).setPosition(C.clone().addScaledVector(N, S.glass - 1)); mesh.frustumCulled = false;

  let aspect = 16 / 9, pw = S.w, ph = S.h, layout = null, lum = null, has = false;
  const LW = 192, LH = 108, lowRT = new THREE.WebGLRenderTarget(LW, LH, { depthBuffer: false }), px = new Uint8Array(LW * LH * 4);
  function draw(target) { const prev = renderer.getRenderTarget(); renderer.setRenderTarget(target); renderer.render(scene, cam); renderer.setRenderTarget(prev); }
  // 页面的骨架：main.js 量出来的字行和标本图的位置（都是 0…1，y 从上往下）。没有的话用一份通用的
  const GENERIC = { hero: { x: .56, y: .16, w: .36, h: .64 }, rects: [{ x: .08, y: .2, w: .2, h: .16 }, { x: .08, y: .42, w: .34, h: .05 }, ...Array.from({ length: 7 }, (_, i) => ({ x: .08, y: .54 + i * .04, w: i % 3 === 2 ? .22 : .36, h: .018 }))] };
  function scatter() {
    const L = layout || GENERIC, rects = L.rects.filter((r) => r.w > 0 && r.h > 0 && r.y < 1 && r.y + r.h > 0);
    const hero = L.hero || GENERIC.hero;
    mU.uHero.value.set(hero.x, 1 - hero.y - hero.h, hero.x + hero.w, 1 - hero.y);
    // 终点：按面积分给每一行字
    let total = 0; const cum = rects.map((r) => (total += Math.pow(r.w * r.h, 0.62)));   // 大字不按面积给点：不然一个大号的编号就是一整块亮斑
    for (let i = 0; i < COUNT; i++) {
      if (!rects.length) { B[i * 2] = Math.random(); B[i * 2 + 1] = Math.random(); continue; }
      const u = Math.random() * total; let k = 0; while (cum[k] < u) k++;
      const r = rects[k]; B[i * 2] = r.x + Math.random() * r.w; B[i * 2 + 1] = 1 - (r.y + (.18 + .64 * Math.random()) * r.h);
    }
    // 起点：放大的那张图上亮的地方（没有图时均匀撒）
    if (lum) {
      let sum = 0; const c2 = new Float32Array(LW * LH); for (let i = 0; i < LW * LH; i++) { const v = lum[i * 4 + 1] / 255; c2[i] = (sum += v * v + .002); }
      for (let i = 0; i < COUNT; i++) {
        const u = Math.random() * sum; let lo = 0, hi = LW * LH - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (c2[m] < u) lo = m + 1; else hi = m; }
        A[i * 2] = ((lo % LW) + Math.random()) / LW; A[i * 2 + 1] = (Math.floor(lo / LW) + Math.random()) / LH;
      }
    }
    dotGeo.attributes.aA.needsUpdate = dotGeo.attributes.aB.needsUpdate = true;
  }
  // 在截面上找一块值得放大的地方：全在人体里面、明暗变化最多的那一窗
  function findZoom() {
    const prevZ = mU.uZoom.value.clone(), s = [mU.uScan.value, mU.uReorg.value, mU.uMarks.value];
    mU.uZoom.value.set(.5, .5, 1, 0); mU.uScan.value = 1; mU.uReorg.value = 0; mU.uMarks.value = 0; dots.visible = false;
    // 先把整张截面画小了读回来（不放大：窗高 1）
    const a0 = mU.uAspect.value; mU.uAspect.value = 1; draw(lowRT); renderer.readRenderTargetPixels(lowRT, 0, 0, LW, LH, px); mU.uAspect.value = a0;
    const g = (x, y) => px[(Math.min(LH - 1, Math.max(0, y)) * LW + Math.min(LW - 1, Math.max(0, x))) * 4 + 1];
    const hz = .16, wx = Math.round(hz * Math.min(1.6, aspect) * LW / 2), wy = Math.round(hz * LH / 2);
    let best = -1, bx = .5, by = .5;
    for (let cy = wy; cy < LH - wy; cy += 3) for (let cx = wx; cx < LW - wx; cx += 3) {
      let n = 0, s1 = 0, s2 = 0, dark = 0;
      for (let y = cy - wy; y <= cy + wy; y += 2) for (let x = cx - wx; x <= cx + wx; x += 2) { const v = g(x, y); n++; s1 += v; s2 += v * v; if (v < 6) dark++; }
      const varc = s2 / n - (s1 / n) ** 2, score = varc * (1 - Math.min(1, dark / n * 3)) * (1 - .5 * Math.abs(cy / LH - .55));
      if (score > best) { best = score; bx = cx / LW; by = cy / LH; }
    }
    [mU.uScan.value, mU.uReorg.value, mU.uMarks.value] = s; dots.visible = true;
    if (best <= 0) { mU.uZoom.value.copy(prevZ); return; }
    mU.uZoom.value.set(bx, by, hz, 0);
  }
  function sample() {   // 放大以后的图读回来，给点的起点用
    const s = [mU.uScan.value, mU.uReorg.value, mU.uMarks.value]; mU.uScan.value = 1; mU.uReorg.value = 0; mU.uMarks.value = 0; dots.visible = false;
    draw(lowRT); renderer.readRenderTargetPixels(lowRT, 0, 0, LW, LH, px); lum = px;
    [mU.uScan.value, mU.uReorg.value, mU.uMarks.value] = s; dots.visible = true;
  }

  return {
    mesh, uniforms: pU, micro: mU, rt, N, C,
    // 窗口的宽高比变了：页面在屏幕上占的那一块跟着变（宽屏占满宽，窄屏占满高）
    setAspect(a) {
      aspect = a; const W = S.w - 2 * MARGIN, Hh = S.h - 2 * MARGIN;
      if (a >= W / Hh) { pw = W; ph = W / a; } else { ph = Hh; pw = Hh * a; }
      const gw = S.w - 16, gh = S.h - 16;
      pU.uRect.value.set(.5 - pw / gw / 2, .5 - ph / gh / 2, .5 + pw / gw / 2, .5 + ph / gh / 2);
      mU.uAspect.value = a; rt.setSize(Math.max(64, Math.round(H * Math.min(a, 2.6))), H);
      dU.uSize.value = Math.max(1.4, H / 330);
      if (has) { sample(); scatter(); }
    },
    get page() { return { w: pw, h: ph }; },
    // 进屏最后一刻镜头的位置：正对页面，页面恰好占满窗口
    endView() { const d = (ph / 2) / Math.tan(FOV_END * Math.PI / 360); return { pos: C.clone().addScaledVector(N, S.glass - 1 + d), look: C.clone().addScaledVector(N, S.glass - 1), fov: FOV_END }; },
    // 页面四个角（左上、右上、右下、左下），显微镜的局部坐标
    corners() { const o = C.clone().addScaledVector(N, S.glass - 1); return [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([sx, sy]) => o.clone().addScaledVector(R, sx * pw / 2).addScaledVector(Uv, sy * ph / 2)); },
    // 换一片：这一片的截面和掩膜
    setSection(sec, mask) { has = !!sec; mU.uSec.value = sec || blank; mU.uMask.value = mask || white; mU.uHas.value = has ? 1 : 0; findZoom(); sample(); scatter(); },
    setLayout(l) { layout = l; scatter(); },
    // 这一片的截面，画成一张普通的图（给下一页里的标本图）
    image(size = 768) {
      const t = new THREE.WebGLRenderTarget(size, size, { depthBuffer: false }), s = [mU.uScan.value, mU.uReorg.value, mU.uMarks.value, mU.uAspect.value], hero = mU.uHero.value.clone();
      mU.uScan.value = 1; mU.uReorg.value = 1; mU.uMarks.value = 0; mU.uAspect.value = 1; mU.uHero.value.set(0, 0, 1, 1); dots.visible = false;
      draw(t); const buf = new Uint8Array(size * size * 4); renderer.readRenderTargetPixels(t, 0, 0, size, size, buf); t.dispose();
      [mU.uScan.value, mU.uReorg.value, mU.uMarks.value, mU.uAspect.value] = s; mU.uHero.value.copy(hero); dots.visible = true;
      const c = document.createElement('canvas'); c.width = c.height = size; const g = c.getContext('2d'), img = g.createImageData(size, size);
      for (let y = 0; y < size; y++) img.data.set(buf.subarray((size - 1 - y) * size * 4, (size - y) * size * 4), y * size * 4);   // 上下颠倒过来
      g.putImageData(img, 0, 0); return c;
    },
    set(p, time, expo) { mU.uScan.value = p.scan; mU.uReorg.value = p.reorg; mU.uTime.value = time; pU.uOn.value = Math.min(1, p.scan * 14); pU.uExpo.value = expo; },
    render() { if (pU.uOn.value > 0) draw(rt); },
    dispose() { rt.dispose(); lowRT.dispose(); },
  };
}
