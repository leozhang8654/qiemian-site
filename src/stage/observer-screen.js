// 显微镜的显示屏：屏幕上的东西先画进一张离屏贴图，再由屏幕这块板子显示出来。
//   1 扫描：切片的截面（就是切口上那一张，anatomy.js 烘的）放大到看得见组织的倍数，先粗后细一行行扫出来；
//   2 放大：从那一张截面一路往里放大，组织、细胞、细胞里面，到一个细胞的核；
//   3 核打开，里面是下一页：真正的网页（main.js 里的 iframe，用 matrix3d 贴在屏幕上）按同一条轮廓露出来，直到占满。
//     洞的大小和位置在 observer/aperture.js 里算，两边共用；下一页是平面还是三维、什么颜色，这里都不关心。
// 贴图里的颜色按「眼睛最后看到的样子」存；屏幕的着色器把色调映射反算掉，这样它和盖上来的真实页面明暗接得上。
import * as THREE from 'three';
import { FIRST_PASS, scanLine } from '../observer/sequence.js';
import { CELLS, NUCLEUS, GLSL_OUTLINE, zoomRange, view } from '../observer/aperture.js';
import { GLSL_NOISE } from './citymat.js';

export const FOV_END = 30;        // 进屏的最后一刻，镜头的视野角
const MARGIN = 26;                // 页面四周留给边框的一圈（米）
const QUAD_VS = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }';

const MICRO_FS = /* glsl */ `
  uniform sampler2D uSec, uMask;
  uniform float uScan, uRow, uTime, uAspect, uHas, uMarks, uMode, uCells, uData;
  uniform float uSpan, uCore, uHole, uSeep, uRimK; uniform vec2 uFocus, uOff, uAt, uHalf; uniform vec3 uTint;
  varying vec2 vUv;
  ${GLSL_NOISE}
  ${GLSL_OUTLINE}

  // 细胞的分界，坐标始终锚在原切面上。焦点那里正好有一个细胞：放大到最后进的就是它
  vec2 cells(vec2 p, vec2 home) {
    vec2 i = floor(p), f = fract(p);
    float a = length(p-home), b = 9.;
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 r = g + .12 + .76*vec2(h21(i+g), h21(i+g+73.)) - f;
      if (length(p+r-home) < .82) continue;
      float d = length(r);
      if (d < a) { b = a; a = d; } else b = min(b,d);
    }
    return vec2(a,b-a);
  }
  float pulse(float u,float width) {
    float d = abs(fract(u+.5)-.5), aa = max(fwidth(u),.0001);
    return (1.-smoothstep(width-aa*.5,width+aa*.5,d))*(1.-smoothstep(.43,1.,aa));
  }
  // 细胞里面的纤维网。放大多少倍，屏幕上看到的疏密都一样：旧的一层淡出去，更细的一层淡进来，所以永远有东西可以再往里看
  vec2 web(vec2 rel) {
    float n = log2(4.2/uSpan), i = floor(n), f = fract(n);
    vec2 sum = vec2(0.);
    for (int k = 0; k < 3; k++) {
      float o = i + 1. - float(k), w = k == 0 ? f*.5 : k == 1 ? 1.-.5*f : .5*(1.-f);
      vec2 q = rel*exp2(o) + vec2(17.3,9.1)*mod(o,7.);
      float v = vn2(q + .8*vn2(q*.6+31.));
      sum += w*vec2(v, pow(1.-abs(2.*v-1.),7.));
    }
    return sum;
  }
  void main(){
    vec2 p = vUv, P = (p-.5)*vec2(uAspect,1.);
    if (uMode > .5) {   // 1：整张画小了读回去找焦点（只取人体，排除椅子；亮度为零的组织也算有效像素）。2：原片
      vec4 t = texture2D(uSec,p); vec2 m = texture2D(uMask,p).rg;
      gl_FragColor = uMode < 1.5 ? vec4(m.r,m.r*(.12+dot(t.rgb,vec3(.79,1.,.42))),0.,1.)
        : vec4(mix(vec3(.02,.05,.05)+.25*m.g,t.rgb*1.5+vec3(.004,.008,.007),uHas)*max(m.r,m.g),1.);
      return;
    }
    vec2 rel = P*uSpan + uOff, uv = uFocus + rel;
    vec4 t = texture2D(uSec,uv);
    vec2 mask = texture2D(uMask,uv).rg;
    float ins = max(mask.r,mask.g);
    if (any(lessThan(uv,vec2(0.))) || any(greaterThan(uv,vec2(1.)))) ins = 0.;
    vec2 stepUV = 1./vec2(textureSize(uSec,0));
    float hx = texture2D(uSec,uv+vec2(stepUV.x,0.)).a-texture2D(uSec,uv-vec2(stepUV.x,0.)).a;
    float hy = texture2D(uSec,uv+vec2(0.,stepUV.y)).a-texture2D(uSec,uv-vec2(0.,stepUV.y)).a;
    float relief = clamp(.46+(hx*.8+hy)*2.75,0.,1.);
    float tissue = dot(t.rgb,vec3(.27,.58,.15));
    float luma = clamp(pow(tissue*2.7,.79)*(.45+.76*relief),0.,.93);
    // 四层，前后叠着过渡：截面 → 组织里的细胞 → 层析等值线和采样点 → 细胞里面
    float fine = (1.-smoothstep(.05,.21,uSpan))*uHas*uCells;
    float data = (1.-smoothstep(.034,.07,uSpan))*smoothstep(.006,.022,uSpan)*uData;
    float deep = 1.-smoothstep(.0045,.026,uSpan);
    vec2 home = uFocus*CELLS, f = home + rel*CELLS;
    vec2 warp = vec2(vn2(f*.91),vn2(f*.71+42.)) - vec2(vn2(home*.91),vn2(home*.71+42.));
    vec2 c = cells(f + .34*warp, home);
    float wall = 1.-smoothstep(.018,.102,c.y);
    float body = 1.-smoothstep(.042,.15,c.x);
    float ridges = pulse(17.*t.a+vn2(uv*125.)*.85,.052);
    float g = mix(.22+.13*mask.g,luma,uHas);
    g = mix(g,g*(.72+.31*c.x)+wall*.23+body*.28*(1.-deep)+.13*ridges,fine);
    vec2 net = web(rel);
    float px = uSpan*CELLS/960.;   // 一个像素是几个细胞宽
    float skin = exp(-c.y/max(.016,px*2.)) + .55*exp(-abs(c.y-.07)/max(.008,px*1.6));
    float inner = .085 + .12*net.x + .2*net.y + .36*skin + .1*exp(-abs(c.x-NUCLEUS*1.02)/max(.012,px*2.));
    g = mix(g,mix(g*.34,inner,.86),deep*max(uCells,.35));
    vec3 micro = mix(vec3(.014,.044,.046),vec3(.87,.956,.912),g);
    vec2 q = f*3.6;
    float iso = pulse((g*.6+t.a*.64)*9.,.068), row = pulse(q.y+(g-.4)*2.,.068), node = pulse(q.x,.17)*pulse(q.y,.16);
    vec3 grid = vec3(.52,.835,.785)*((row*.43+node*.88)*(.12+g)+.47*iso+.09*g);
    vec3 col = mix(micro,max(grid,micro*.42),clamp(data,0.,1.))*ins;
    // 逐行扫出来
    float signal = smoothstep(-.02,.0,p.y+(uScan < FIRST_PASS ? uRow : 1.)-1.);
    col *= signal*(.59+.41*smoothstep(.36,.68,uScan));
    col += vec3(.49,.86,.81)*exp(-abs(p.y-1.+uRow)*260.)*.56*(1.-smoothstep(.52,.79,uScan));
    // 角标和比例尺：放大起来以后退下
    vec2 d = min(p,1.-p)*vec2(uAspect,1.);
    float corner = step(d.x,.055)*step(d.y,.055)*(step(abs(d.x-.03),.0013)+step(abs(d.y-.03),.0013));
    float bar = step(abs(p.y-.08),.0019)*step(.07,p.x)*step(p.x,.17);
    bar += step(abs(p.y-.08),.008)*(step(abs(p.x-.07),.001)+step(abs(p.x-.17),.001));
    col += vec3(.55,.9,.78)*min(1.,corner+bar)*uMarks*smoothstep(.33,.42,uScan)*smoothstep(.01,.06,uSpan)*.69;
    // 核：下一页的颜色先从里面透出来，然后它打开。洞里填的是下一页的底色，真正的网页（iframe）按同一条轮廓盖在上面
    vec2 n = P-uAt; float r = length(n)/outline(atan(n.y,n.x)+(dot(n,n) > 0. ? 0. : 1.)), aa = max(fwidth(r),.0005);
    float seen = smoothstep(.003,.012,uCore), inCore = 1.-smoothstep(uCore-aa,uCore+aa,r);
    vec3 light = mix(vec3(.7,.86,.8),uTint/max(max(uTint.r,uTint.g),max(uTint.b,.04)),.45*smoothstep(.05,.3,max(uTint.r,max(uTint.g,uTint.b))));
    col = mix(col,mix(col*.4+light*.05*net.y,uTint,uSeep*.6*(1.-smoothstep(0.,1.1,r/max(uCore,.0001)))),inCore*seen);
    float edge = uHole > .0005 ? uHole : uCore, far = max(r-edge,0.);
    float rim = exp(-far/(.0022+.009*edge))*.62 + exp(-far/(.008+.15*edge))*.11;   // 一道薄边，加一点点散开的光：克制，不要霓虹
    col += light*rim*step(edge-aa,r)*seen*(.35+.65*uSeep)*uRimK;
    col += (h21(gl_FragCoord.xy+fract(uTime)*73.)-.5)*.025*signal;
    // 网页盖住的地方反正看不见，压暗：不然白底、艳色的页面会从底下透过泛光，把洞口糊成一团
    vec3 fill = uTint*(all(lessThan(abs(P),uHalf-.004)) ? .22 : .8);
    col = mix(col,fill,(1.-smoothstep(uHole-aa,uHole+aa,r))*step(.0005,uHole));
    gl_FragColor = vec4(col,1.);
  }
`;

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
  const H = low ? 576 : 1080;
  const rt = new THREE.WebGLRenderTarget(Math.round(H * panelAspect), H, { depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
  const blank = new THREE.DataTexture(new Uint8Array([20, 40, 36, 128]), 1, 1); blank.needsUpdate = true;
  const white = new THREE.DataTexture(new Uint8Array([255, 0, 0, 255]), 1, 1); white.needsUpdate = true;
  const mU = { uSec: { value: blank }, uMask: { value: white }, uScan: { value: 0 }, uRow: { value: 0 }, uTime: { value: 0 }, uAspect: { value: panelAspect }, uHas: { value: 0 }, uMarks: { value: 1 },
    uMode: { value: 0 }, uCells: { value: 1 }, uData: { value: 1 }, uRimK: { value: 1 },
    uSpan: { value: 1 }, uCore: { value: 0 }, uHole: { value: 0 }, uSeep: { value: 0 }, uFocus: { value: new THREE.Vector2(.5, .5) }, uOff: { value: new THREE.Vector2() }, uAt: { value: new THREE.Vector2() }, uHalf: { value: new THREE.Vector2(.5, .5) },
    uTint: { value: new THREE.Vector3(.004, .008, .012) } };
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), scene = new THREE.Scene();
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ vertexShader: QUAD_VS, fragmentShader: MICRO_FS, defines: { FIRST_PASS, CELLS: CELLS.toFixed(1), NUCLEUS }, uniforms: mU, depthTest: false, depthWrite: false }));
  quad.frustumCulled = false; scene.add(quad);

  // 屏幕这块板：整块玻璃是 S.w × S.h；页面按窗口的宽高比放在正中
  const pU = { uTex: { value: rt.texture }, uOn: { value: 0 }, uBright: { value: 1 }, uExpo: { value: 1 }, uTime: mU.uTime, uStandby: { value: 1 }, uGlass: { value: 1 }, uFade: fade,
    uKey: key, uSkyHor: sky.uSkyHor, uSkyGlow: sky.uSkyGlow };
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(S.w - 16, S.h - 16), new THREE.ShaderMaterial({ vertexShader: PANEL_VS, fragmentShader: PANEL_FS, uniforms: pU }));
  mesh.matrixAutoUpdate = false; mesh.matrix.makeBasis(R, Uv, N).setPosition(C.clone().addScaledVector(N, S.glass - 1)); mesh.frustumCulled = false;

  let pw = S.w, ph = S.h, depth = .62, zoom = 1, innerFace = false, range = [1, .001];
  const page = { a: panelAspect, k: 1 }, focus = [.5, .5]; let hole = null;
  const LW = 192, LH = 108, lowRT = new THREE.WebGLRenderTarget(LW, LH, { depthBuffer: false }), px = new Uint8Array(LW * LH * 4);
  function draw(target) { mU.uRow.value = scanLine(mU.uScan.value); const prev = renderer.getRenderTarget(); renderer.setRenderTarget(target); renderer.render(scene, cam); renderer.setRenderTarget(prev); }
  // 在截面上找一块值得放大的地方：全在人体里面、明暗变化最多的那一窗
  function findZoom() {
    // 先把整张截面画小了读回来
    mU.uMode.value = 1; draw(lowRT); renderer.readRenderTargetPixels(lowRT, 0, 0, LW, LH, px); mU.uMode.value = 0;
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
      candidates.push({ score, cx: x, cy: y });
    }
    candidates.sort((a, b) => b.score - a.score);
    const peak = candidates[0];
    // 共用的切面从内侧观察时选另一块有组织的视野，仍使用同一张真实截面。
    const other = innerFace && candidates.find(({cx, cy}) =>
      Math.abs(cx - peak.cx) > wx * 2 || Math.abs(cy - peak.cy) > wy * 2);
    const best = other || peak;
    // 一直放大到底，焦点非得落在人体里面不可：偏到缝里或边外，就挪到最近的一块组织上
    if (best) {
      let near = Infinity, fx = best.cx, fy = best.cy;
      for (let y = 2; y < LH - 2; y++) for (let x = 2; x < LW - 2; x++) {
        const d = (x + .5 - best.cx) ** 2 + (y + .5 - best.cy) ** 2;
        if (d < near && [[0, 0], [2, 0], [-2, 0], [0, 2], [0, -2]].every(([i, k]) => px[((y + k) * LW + x + i) * 4] > 200 && g(x + i, y + k) > 14)) { near = d; fx = x + .5; fy = y + .5; }
      }
      best.cx = fx; best.cy = fy;
    }
    focus[0] = best ? best.cx / LW : .5; focus[1] = best ? best.cy / LH : .5; mU.uFocus.value.set(focus[0], focus[1]);
  }

  return {
    mesh, uniforms: pU, micro: mU, rt, N, C,
    retune(t) {
      const nextZoom = THREE.MathUtils.clamp(t.screenZoom, .5, 2), changed = zoom !== nextZoom;
      zoom = nextZoom; depth = THREE.MathUtils.clamp(t.screenDepth, .3, 1);
      mU.uCells.value = t.screenCells; mU.uData.value = t.screenData; mU.uRimK.value = t.screenRim;
      if (changed && mU.uHas.value) findZoom();   // 取样的窗变大变小：重选焦点
    },
    // 窗口的宽高比变了：页面在屏幕上占的那一块跟着变（宽屏占满宽，窄屏占满高）
    setAspect(a) {
      const W = S.w - 2 * MARGIN, Hh = S.h - 2 * MARGIN;
      if (a >= W / Hh) { pw = W; ph = W / a; } else { ph = Hh; pw = Hh * a; }
      page.a = a; page.k = ph / (S.h - 16); range = zoomRange(panelAspect, page);
    },
    get page() { return { w: pw, h: ph }; },
    // 进屏最后一刻镜头的位置：正对页面，页面恰好占满窗口
    endView() { const d = (ph / 2) / Math.tan(FOV_END * Math.PI / 360); return { pos: C.clone().addScaledVector(N, S.glass - 1 + d), look: C.clone().addScaledVector(N, S.glass - 1), fov: FOV_END }; },
    // 页面四个角（左上、右上、右下、左下），显微镜的局部坐标
    corners() { const o = C.clone().addScaledVector(N, S.glass - 1); return [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([sx, sy]) => o.clone().addScaledVector(R, sx * pw / 2).addScaledVector(Uv, sy * ph / 2)); },
    // 换一片：这一片的截面和掩膜
    setSection(sec, mask, reverse = false) { innerFace = reverse; mU.uSec.value = sec || blank; mU.uMask.value = mask || white; mU.uHas.value = sec ? 1 : 0; findZoom(); },
    // 下一页的底色（0…1 的红绿蓝，眼睛看到的样子）：先从核里透出来，真正的网页盖上来之前也由它填着
    setTint([r, g, b]) { mU.uTint.value.set(r, g, b); },
    // 这一刻洞在哪、多大、后面那一页多大（aperture.js 的 view）；page 是那一页在屏幕上占的比例
    get hole() { return hole && { ...hole, page }; },
    // 这一片的截面，画成一张普通的图（给下一页里的标本图）
    image(size = 768) {
      const t = new THREE.WebGLRenderTarget(size, size, { depthBuffer: false });
      mU.uMode.value = 2; draw(t); mU.uMode.value = 0;
      const buf = new Uint8Array(size * size * 4); renderer.readRenderTargetPixels(t, 0, 0, size, size, buf); t.dispose();
      const c = document.createElement('canvas'); c.width = c.height = size; const g = c.getContext('2d'), img = g.createImageData(size, size);
      for (let y = 0; y < size; y++) img.data.set(buf.subarray((size - 1 - y) * size * 4, (size - y) * size * 4), y * size * 4);   // 上下颠倒过来
      g.putImageData(img, 0, 0); return c;
    },
    set(p, time, expo) {
      mU.uScan.value = p.scan; mU.uTime.value = time; pU.uOn.value = Math.min(1, p.scan * 14); pU.uExpo.value = expo;
      hole = view(p, { range, focus, page, depth });
      mU.uSpan.value = hole.span; mU.uCore.value = hole.core; mU.uHole.value = hole.hole; mU.uOff.value.set(...hole.off); mU.uAt.value.set(...hole.at); mU.uHalf.value.set(page.a * page.k * hole.scale / 2, page.k * hole.scale / 2);
      mU.uSeep.value = THREE.MathUtils.smoothstep(p.zoom, .22, .5);
    },
    render() { if (pU.uOn.value > 0) draw(rt); },
    dispose() { rt.dispose(); lowRT.dispose(); },
  };
}
