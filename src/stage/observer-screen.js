// 显微镜的显示屏：屏幕上的东西先画进一张离屏贴图，再由屏幕这块板子显示出来。
//   1 扫描：切片的截面（就是切口上那一张，anatomy.js 烘的）放大到看得见组织的倍数，先粗后细一行行扫出来；
//   2 重组：图像缩回成下一页里那张标本图，图上亮的地方散成一群点，飞到下一页的字行上，排成页面的骨架；
//   3 之后真实的页面（main.js 里的 iframe，用 matrix3d 贴在屏幕上）盖在骨架上面。
// 贴图里的颜色按「眼睛最后看到的样子」存；屏幕的着色器把色调映射反算掉，这样它和盖上来的真实页面明暗接得上。
import * as THREE from 'three';
import { FIRST_PASS, scanLine } from '../observer/sequence.js';
import { GLSL_NOISE } from './citymat.js';

export const FOV_END = 30;        // 进屏的最后一刻，镜头的视野角
const MARGIN = 26;                // 页面四周留给边框的一圈（米）
const QUAD_VS = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }';

const MICRO_FS = /* glsl */ `
  uniform sampler2D uSec, uMask;
  uniform float uScan, uRow, uReorg, uTime, uAspect, uHas, uMarks;
  uniform vec4 uZoom, uHero, uPage;
  uniform float uCells, uData;
  varying vec2 vUv;
  ${GLSL_NOISE}

  // 聚焦后可分辨出相邻胞核的分界，坐标始终锚在原切面的纹理空间。
  vec2 cells(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    float a = 9., b = 9.;
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 r = g + .12 + .76*vec2(h21(i+g), h21(i+g+73.)) - f;
      float d = length(r);
      if (d < a) { b = a; a = d; } else b = min(b,d);
    }
    return vec2(a,b-a);
  }
  float pulse(float u,float width) {
    float d = abs(fract(u+.5)-.5), aa = max(fwidth(u),.0001);
    return (1.-smoothstep(width-aa*.5,width+aa*.5,d))*(1.-smoothstep(.43,1.,aa));
  }
  void main(){
    float e = smoothstep(.275,.81,uReorg);
    vec2 cell = uPage.zw-uPage.xy;
    vec4 rc = mix(vec4(0.,0.,1.,1.),uPage.xyxy + uHero*cell.xyxy,e);
    vec2 size = max(rc.zw-rc.xy,vec2(.0001)), p = (vUv-rc.xy)/size;
    float asp = size.x*uAspect/size.y;
    float dive = smoothstep(.39,.93,uScan)*(1.-e);
    float span = exp(mix(log(max(1./asp,1.)),log(uZoom.z),dive));
    vec2 uv = mix(vec2(.5),uZoom.xy,1.-pow(1.-dive,3.)) + (p-.5)*vec2(asp,1.)*span;
    vec4 t = texture2D(uSec,uv);
    vec2 mask = texture2D(uMask,uv).rg;
    if (uZoom.w < 0.) {
      // 选焦点时只取人体，排除椅子。亮度为零的组织也算有效像素。
      gl_FragColor=vec4(mask.r,mask.r*(.12+dot(t.rgb,vec3(.79,1.,.42))),0.,1.);
      return;
    }
    float ins = max(mask.r,mask.g);
    if (any(lessThan(uv,vec2(0.))) || any(greaterThan(uv,vec2(1.)))) ins=0.;
    vec2 stepUV = 1./vec2(textureSize(uSec,0));
    float hx = texture2D(uSec,uv+vec2(stepUV.x,0.)).a-texture2D(uSec,uv-vec2(stepUV.x,0.)).a;
    float hy = texture2D(uSec,uv+vec2(0.,stepUV.y)).a-texture2D(uSec,uv-vec2(0.,stepUV.y)).a;
    float relief = clamp(.46+(hx*.8+hy)*2.75,0.,1.);
    float tissue = dot(t.rgb,vec3(.27,.58,.15));
    float luma = clamp(pow(tissue*2.7,.79)*(.45+.76*relief),0.,.93);
    float fine = smoothstep(.38,.89,dive)*uHas*uCells;
    vec2 f = uv*346.;
    vec2 c = cells(f + .34*vec2(vn2(f*.91),vn2(f*.71+42.)));
    float wall = 1.-smoothstep(.018,.102,c.y);
    float core = 1.-smoothstep(.042,.15,c.x);
    float ridges = pulse(17.*t.a+vn2(uv*125.)*.85,.052);
    float g = mix(.22+.13*mask.g,luma,uHas);
    g = mix(g,g*(.72+.31*c.x)+wall*.23+core*.28+ .13*ridges,fine);
    vec3 micro = mix(vec3(.014,.044,.046),vec3(.87,.956,.912),g);
    // 同一场的连续密度 → 层析等值线 → 有向采样阵列。暗部保留层间的空隙。
    float lattice = smoothstep(.8,.936,uScan);
    vec2 q = f*3.6;
    float iso = pulse((g*.6 + t.a*.64)*9.,.068);
    float row = pulse(q.y + (g-.4)*2.,.068);
    float node = pulse(q.x,.17)*pulse(q.y,.16);
    vec3 data = vec3(.52,.835,.785)*((row*.43 + node*.88)*(.12+g) + .47*iso + .09*g);
    vec3 image = mix(micro,data*uData,lattice)*ins;
    float trace = uScan < FIRST_PASS ? uRow : 1.;
    float scanY = 1.-uRow;
    float signal = smoothstep(-.02,.0,p.y+trace-1.);
    image *= signal*(.59+.41*smoothstep(.36,.68,uScan));
    image += vec3(.49,.86,.81)*exp(-abs(p.y-scanY)*260.)*.56*(1.-smoothstep(.52,.79,uScan));
    image += (h21(gl_FragCoord.xy+fract(uTime)*73.)-.5)*.025*signal;
    image *= 1. - smoothstep(.20,.48,uReorg);
    // 还原页面自己使用的原片，采样倍率和取景框一同落到 data-specimen。
    vec3 plain = mix(micro,t.rgb*1.5 + vec3(.004,.008,.007),uHas)*ins;
    vec3 col = mix(image,plain,smoothstep(.46,.95,e));
    vec2 d = min(p,1.-p)*size*vec2(uAspect,1.);
    float corner = step(d.x,.055)*step(d.y,.055)*(step(abs(d.x-.03),.0013)+step(abs(d.y-.03),.0013));
    float lengthBar = min(.16,.035/(span*asp));
    float bar = step(abs(p.y-.08),.0019)*step(.07,p.x)*step(p.x,.07+lengthBar);
    bar += step(abs(p.y-.08),.008)*(step(abs(p.x-.07),.001)+step(abs(p.x-.07-lengthBar),.001));
    col += vec3(.55,.9,.78)*min(1.,corner+bar)*uMarks*smoothstep(.33,.42,uScan)*(1.-smoothstep(0.,.36,uReorg))*.69;
    if (min(d.x,d.y)<0.) col=vec3(0.);
    gl_FragColor = vec4(col,1.);
  }
`;

const DOT_VS = /* glsl */ `
  attribute vec2 aA, aB; attribute float aS; uniform vec4 uPage; uniform float uReorg, uSize, uInk; varying float vA;
  void main(){
    float t = smoothstep(.07,.648,uReorg - .097*aA.x - .038*aS);
    // 先向字行的基线收拢，再沿基线进入笔画。按源图横行顺序取样，保持相邻关系。
    vec2 p = mix(aA,mix(uPage.xy,uPage.zw,aB),vec2(t*t,t*(2.-t)));
    p.y += .022*sin(aA.x*7.+aA.y*13.)*sin(t*3.14159);
    float travel = 4.*t*(1.-t);
    vA = smoothstep(0.,.185,uReorg)*(.44+.38*t+.30*travel);
    gl_Position = vec4(p*2. - 1., 0., 1.); gl_PointSize = uSize*uInk*(1.09+.40*travel);
  }`;
const DOT_FS = /* glsl */ `varying float vA; void main(){ vec2 d = gl_PointCoord - .5; float a = (1.-smoothstep(.12, .5, length(d)))*vA; gl_FragColor = vec4(vec3(.71,.796,.779)*a, a); }`;

const PANEL_VS = 'varying vec2 vUv; varying vec3 vW, vN; void main(){ vUv = uv; vec4 w = modelMatrix*vec4(position, 1.); vW = w.xyz; vN = normalize(mat3(modelMatrix)*normal); gl_Position = projectionMatrix*viewMatrix*w; }';
const PANEL_FS = /* glsl */ `
  uniform sampler2D uTex; uniform float uOn, uBright, uExpo, uTime, uStandby, uGlass, uFade; uniform vec3 uKey, uSkyHor, uSkyGlow;
  varying vec2 vUv; varying vec3 vW, vN;
  // ACES 的反函数（逐通道）：让贴图里的颜色经过后期以后还是原来的样子
  vec3 unTone(vec3 y){ y = clamp(y, 0., .985); vec3 a = 1. - .983729*y, b = .0245786 - .432951*y, c = -(.000090537 + .238081*y); return (-b + sqrt(max(b*b - 4.*a*c, 0.)))/(2.*a); }
  void main(){
    vec3 c = texture2D(uTex,vUv).rgb*uOn;
    // 待机：屏幕中间一道很淡、缓慢呼吸的线
    float sb = uStandby*(1. - uOn)*exp(-abs(vUv.y - .5)*700.)*smoothstep(.3, .42, vUv.x)*(1.-smoothstep(.58,.7,vUv.x))*(.21+.08*sin(uTime*.9));
    c += vec3(.4,.85,.7)*sb;
    vec3 lin = unTone(pow(c, vec3(2.2)))*.6/max(uExpo, .05)*uBright;
    // 玻璃：斜着看时映出一点天色，正对时什么都没有
    vec3 V = normalize(cameraPosition - vW), N = normalize(vN); float F = pow(1. - abs(dot(N, V)), 5.);
    vec3 R = reflect(-V, N);
    lin += ((uSkyHor + uSkyGlow)*1.2*exp(-abs(R.y)*5.) + vec3(.9,1.,.95)*pow(max(dot(R, uKey), 0.), 90.)*.5)*F*uGlass;
    float ribs = pow(.5+.5*cos(86.*vUv.x+R.x*14.),14.);
    lin += vec3(.016,.024,.036)*uGlass*(1.-uOn)*(.22+vUv.y*vUv.y*(.65+.34*ribs));
    gl_FragColor = vec4(lin, uFade);
  }`;

export function makeScreen(renderer, { meta, sky, key, low = false, fade = { value: 1 } }) {
  const S = meta.screen, C = new THREE.Vector3(...S.c), R = new THREE.Vector3(...S.r), Uv = new THREE.Vector3(...S.u), N = new THREE.Vector3(...S.n);
  const panelAspect = (S.w-16) / (S.h-16);
  const H = low ? 576 : 960, COUNT = low ? 14000 : 36000;
  const rt = new THREE.WebGLRenderTarget(Math.round(H * panelAspect), H, { depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
  const blank = new THREE.DataTexture(new Uint8Array([20, 40, 36, 128]), 1, 1); blank.needsUpdate = true;
  const white = new THREE.DataTexture(new Uint8Array([255, 0, 0, 255]), 1, 1); white.needsUpdate = true;
  const mU = { uSec: { value: blank }, uMask: { value: white }, uScan: { value: 0 }, uRow: { value: 0 }, uReorg: { value: 0 }, uTime: { value: 0 }, uAspect: { value: panelAspect }, uHas: { value: 0 }, uMarks: { value: 1 },
    uCells: { value: 1 }, uData: { value: 1 },
    uPage: { value: new THREE.Vector4(0, 0, 1, 1) }, uZoom: { value: new THREE.Vector4(.5, .5, .2, 0) }, uHero: { value: new THREE.Vector4(.56, .2, .92, .84) } };
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), scene = new THREE.Scene();
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ vertexShader: QUAD_VS, fragmentShader: MICRO_FS, defines: { FIRST_PASS }, uniforms: mU, depthTest: false, depthWrite: false }));
  quad.frustumCulled = false; scene.add(quad);
  // 点
  const A = new Float32Array(COUNT * 2), B = new Float32Array(COUNT * 2), Sd = new Float32Array(COUNT), dotGeo = new THREE.BufferGeometry();
  for (let i = 0; i < COUNT; i++) Sd[i] = (i * .61803398875) % 1;
  dotGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(COUNT * 3), 3));
  dotGeo.setAttribute('aA', new THREE.BufferAttribute(A, 2)); dotGeo.setAttribute('aB', new THREE.BufferAttribute(B, 2)); dotGeo.setAttribute('aS', new THREE.BufferAttribute(Sd, 1));
  const dU = { uPage: mU.uPage, uReorg: mU.uReorg, uSize: { value: 2 }, uInk: { value: 1 } };
  const dots = new THREE.Points(dotGeo, new THREE.ShaderMaterial({ vertexShader: DOT_VS, fragmentShader: DOT_FS, uniforms: dU, transparent: true, depthTest: false, depthWrite: false,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor }));
  dots.frustumCulled = false; dots.renderOrder = 2; scene.add(dots);

  // 屏幕这块板：整块玻璃是 S.w × S.h；页面按窗口的宽高比放在正中
  const pU = { uTex: { value: rt.texture }, uOn: { value: 0 }, uBright: { value: 1 }, uExpo: { value: 1 }, uTime: mU.uTime, uStandby: { value: 1 }, uGlass: { value: 1 }, uFade: fade,
    uKey: key, uSkyHor: sky.uSkyHor, uSkyGlow: sky.uSkyGlow };
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(S.w - 16, S.h - 16), new THREE.ShaderMaterial({ vertexShader: PANEL_VS, fragmentShader: PANEL_FS, uniforms: pU }));
  mesh.matrixAutoUpdate = false; mesh.matrix.makeBasis(R, Uv, N).setPosition(C.clone().addScaledVector(N, S.glass - 1)); mesh.frustumCulled = false;

  let pw = S.w, ph = S.h, layout = null, lum = null;
  let zoom = 1, innerFace = false;
  const LW = 192, LH = 108, lowRT = new THREE.WebGLRenderTarget(LW, LH, { depthBuffer: false }), px = new Uint8Array(LW * LH * 4);
  function draw(target) { mU.uRow.value = scanLine(mU.uScan.value); const prev = renderer.getRenderTarget(); renderer.setRenderTarget(target); renderer.render(scene, cam); renderer.setRenderTarget(prev); }
  // 页面的骨架：main.js 量出来的字行和标本图的位置（都是 0…1，y 从上往下）。没有的话用一份通用的
  const GENERIC = { hero: { x: .56, y: .16, w: .36, h: .64 }, rects: [{ x: .08, y: .2, w: .2, h: .16 }, { x: .08, y: .42, w: .34, h: .05 }, ...Array.from({ length: 7 }, (_, i) => ({ x: .08, y: .54 + i * .04, w: i % 3 === 2 ? .22 : .36, h: .018 }))] };
  function scatter() {
    const L = layout || GENERIC, rects = L.rects.filter((r) => r.w > 0 && r.h > 0 && r.y < 1 && r.y + r.h > 0);
    const hero = L.hero || GENERIC.hero;
    mU.uHero.value.set(hero.x, 1 - hero.y - hero.h, hero.x + hero.w, 1 - hero.y);
    // 两端分别按从下到上的累计亮度取样。相邻组织被编进同一行，避免满屏无序飞点。
    let seed = 0x9e37;
    const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    const ink = L.ink;
    let total = 0;
    const cum = rects.map((r) => (total += Math.pow(r.w * r.h, .62)));
    let sum = 0;
    const cdf = new Float32Array(LW * LH);
    for (let i = 0; i < cdf.length; i++) {
      const v = lum ? lum[i * 4 + 1] / 255 : 1;
      cdf[i] = (sum += v*v+.00014);
    }
    let j = 0;
    for (let i = 0; i < COUNT; i++) {
      const u = (i + random()) / COUNT;
      while (j < cdf.length-1 && cdf[j] < u*sum) j++;
      A[2*i] = ((j % LW) + random()) / LW;
      A[2*i+1] = (Math.floor(j / LW) + random()) / LH;
      if (ink?.length) {
        const a = 2 * Math.floor(u * ink.length / 2);
        B[2*i] = ink[a]; B[2*i+1] = ink[a+1];
      } else if (rects.length) {
        let k = 0;
        while (cum[k] < u * total) k++;
        const r = rects[k];
        B[2*i] = r.x + random() * r.w;
        B[2*i+1] = 1 - (r.y + (.18 + .64 * random()) * r.h);
      } else {
        B[2*i] = A[2*i]; B[2*i+1] = A[2*i+1];
      }
    }
    dotGeo.attributes.aA.needsUpdate = dotGeo.attributes.aB.needsUpdate = true;
  }
  // 在截面上找一块值得放大的地方：全在人体里面、明暗变化最多的那一窗
  function findZoom() {
    const s = [mU.uScan.value, mU.uReorg.value, mU.uMarks.value];
    mU.uZoom.value.set(.5, .5, 1, -1); mU.uScan.value = 1; mU.uReorg.value = 0; mU.uMarks.value = 0; dots.visible = false;
    // 先把整张截面画小了读回来（不放大：窗高 1）
    const a0 = mU.uAspect.value; mU.uAspect.value = 1; draw(lowRT); renderer.readRenderTargetPixels(lowRT, 0, 0, LW, LH, px); mU.uAspect.value = a0;
    const g = (x, y) => px[(Math.min(LH - 1, Math.max(0, y)) * LW + Math.min(LW - 1, Math.max(0, x))) * 4 + 1];
    const hz = .088 / zoom, wx = Math.max(3, Math.round(hz * panelAspect * LW / 2)), wy = Math.round(hz * LH / 2);
    const candidates = [];
    for (let cy = wy; cy < LH - wy; cy += 3) for (let cx = wx; cx < LW - wx; cx += 3) {
      let n = 0, s1 = 0, s2 = 0, dark = 0, weightedX = 0, weightedY = 0;
      for (let y = cy - wy; y <= cy + wy; y += 2) for (let x = cx - wx; x <= cx + wx; x += 2) {
        const v = g(x, y);
        n++; s1 += v; s2 += v * v;
        weightedX += (x + .5) * v; weightedY += (y + .5) * v;
        if (v < 6) dark++;
      }
      const varc = s2 / n - (s1 / n) ** 2, score = (varc+25) * (1 - dark / n) ** 6 * (.25 + cy / LH);
      if (score <= 0) continue;
      // 边缘薄片的组织很窄，向其亮度重心靠拢并收紧视野，避免把黑底放到画面中央。
      const sparse = THREE.MathUtils.smoothstep(dark / n, .2, .63);
      const x = THREE.MathUtils.lerp(cx, weightedX / s1, sparse);
      const y = THREE.MathUtils.lerp(cy, weightedY / s1, sparse);
      candidates.push({ score, cx: x, cy: y, span: hz * (1 - .52 * sparse) });
    }
    [mU.uScan.value, mU.uReorg.value, mU.uMarks.value] = s; dots.visible = true;
    candidates.sort((a, b) => b.score - a.score);
    const peak = candidates[0];
    // 共用的切面从内侧观察时选另一块有组织的视野，仍使用同一张真实截面。
    const other = innerFace && candidates.find(({cx, cy}) =>
      Math.abs(cx - peak.cx) > wx * 2 || Math.abs(cy - peak.cy) > wy * 2);
    const focus = other || peak;
    if (focus) mU.uZoom.value.set(focus.cx / LW, focus.cy / LH, focus.span, 0);
    else mU.uZoom.value.set(.5, .5, .87, 0);
  }
  function sample() {   // 放大以后的图读回来，给点的起点用
    const s = [mU.uScan.value, mU.uReorg.value, mU.uMarks.value]; mU.uScan.value = 1; mU.uReorg.value = 0; mU.uMarks.value = 0; dots.visible = false;
    draw(lowRT); renderer.readRenderTargetPixels(lowRT, 0, 0, LW, LH, px); lum = px;
    [mU.uScan.value, mU.uReorg.value, mU.uMarks.value] = s; dots.visible = true;
  }

  return {
    mesh, uniforms: pU, micro: mU, rt, N, C,
    retune(t) {
      const nextZoom = THREE.MathUtils.clamp(t.screenZoom, .5, 2);
      const changed = zoom !== nextZoom || mU.uCells.value !== t.screenCells || mU.uData.value !== t.screenData;
      zoom = nextZoom;
      mU.uCells.value = t.screenCells; mU.uData.value = t.screenData; dU.uInk.value = t.screenInk;
      // 显微倍率改变时重选焦点，重新采样粒子的源位置。保留已经量好的页面。
      if (changed && lum) { findZoom(); sample(); scatter(); }
    },
    // 窗口的宽高比变了：页面在屏幕上占的那一块跟着变（宽屏占满宽，窄屏占满高）
    setAspect(a) {
      const W = S.w - 2 * MARGIN, Hh = S.h - 2 * MARGIN;
      if (a >= W / Hh) { pw = W; ph = W / a; } else { ph = Hh; pw = Hh * a; }
      const gw = S.w - 16, gh = S.h - 16;
      mU.uPage.value.set(.5 - pw / gw / 2, .5 - ph / gh / 2, .5 + pw / gw / 2, .5 + ph / gh / 2);
      // 按物理玻璃的比例采集，横竖屏使用同一视场；仅粒子终点和网页窗口跟随视口。
      dU.uSize.value = Math.max(1.18, H / 374) * Math.min(1, Math.sqrt(a/panelAspect));
    },
    get page() { return { w: pw, h: ph }; },
    // 进屏最后一刻镜头的位置：正对页面，页面恰好占满窗口
    endView() { const d = (ph / 2) / Math.tan(FOV_END * Math.PI / 360); return { pos: C.clone().addScaledVector(N, S.glass - 1 + d), look: C.clone().addScaledVector(N, S.glass - 1), fov: FOV_END }; },
    // 页面四个角（左上、右上、右下、左下），显微镜的局部坐标
    corners() { const o = C.clone().addScaledVector(N, S.glass - 1); return [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([sx, sy]) => o.clone().addScaledVector(R, sx * pw / 2).addScaledVector(Uv, sy * ph / 2)); },
    // 换一片：这一片的截面和掩膜
    setSection(sec, mask, reverse = false) { innerFace = reverse; layout = null; mU.uSec.value = sec || blank; mU.uMask.value = mask || white; mU.uHas.value = sec ? 1 : 0; findZoom(); sample(); scatter(); },
    setLayout(l) { layout = l; scatter(); },
    // 这一片的截面，画成一张普通的图（给下一页里的标本图）
    image(size = 768) {
      const t = new THREE.WebGLRenderTarget(size, size, { depthBuffer: false }), s = [mU.uScan.value, mU.uReorg.value, mU.uMarks.value, mU.uAspect.value], hero = mU.uHero.value.clone(), page = mU.uPage.value.clone();
      mU.uScan.value = 1; mU.uReorg.value = 1; mU.uMarks.value = 0; mU.uAspect.value = 1; mU.uHero.value.set(0, 0, 1, 1); mU.uPage.value.set(0, 0, 1, 1); dots.visible = false;
      draw(t); const buf = new Uint8Array(size * size * 4); renderer.readRenderTargetPixels(t, 0, 0, size, size, buf); t.dispose();
      [mU.uScan.value, mU.uReorg.value, mU.uMarks.value, mU.uAspect.value] = s; mU.uHero.value.copy(hero); mU.uPage.value.copy(page); dots.visible = true;
      const c = document.createElement('canvas'); c.width = c.height = size; const g = c.getContext('2d'), img = g.createImageData(size, size);
      for (let y = 0; y < size; y++) img.data.set(buf.subarray((size - 1 - y) * size * 4, (size - y) * size * 4), y * size * 4);   // 上下颠倒过来
      g.putImageData(img, 0, 0); return c;
    },
    set(p, time, expo) { mU.uScan.value = p.scan; mU.uReorg.value = p.reorg; mU.uTime.value = time; dots.visible = p.reorg > 0; pU.uOn.value = Math.min(1, p.scan * 14); pU.uExpo.value = expo; },
    render() { if (pU.uOn.value > 0) draw(rt); },
    dispose() { rt.dispose(); lowRT.dispose(); },
  };
}
