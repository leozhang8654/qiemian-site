// 《切面》主页灰盒原型：房间分层崩解 → 玻璃降下切开少年 → 切片沿轨道拉开成目录
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { SECTIONS, paint } from './sections.js';
import { buildCity } from './city.js';
import { TUNE_DEFAULTS } from './tune.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
// 人物：Microsoft Rocketbox 角色库 Male_Adult_09（MIT 许可），衣服改成深色；在 Blender 里用骨骼摆成托腮沉思的坐姿。座椅在 Blender 里建模。两者一起导出
// 模型以 glTF JSON 存放（内嵌二进制，在 public/models/）。在本地还原成 GLB 再解析，避免浏览器去请求 data: 地址
async function loadModel(f) {
  const j = await (await fetch(import.meta.env.BASE_URL + 'models/' + f)).json();
  const b64 = j.buffers[0].uri.split(',')[1]; delete j.buffers[0].uri;
  const raw = atob(b64), bin = new Uint8Array(raw.length); for (let i = 0; i < raw.length; i++) bin[i] = raw.charCodeAt(i);
  const pad4 = (n) => (n + 3) & ~3;
  const js = new TextEncoder().encode(JSON.stringify(j)), jl = pad4(js.length), bl = pad4(bin.length);
  const out = new Uint8Array(12 + 8 + jl + 8 + bl), dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, out.length, true);
  dv.setUint32(12, jl, true); dv.setUint32(16, 0x4e4f534a, true); out.fill(0x20, 20, 20 + jl); out.set(js, 20);
  dv.setUint32(20 + jl, bl, true); dv.setUint32(24 + jl, 0x004e4942, true); out.set(bin, 28 + jl);
  return new GLTFLoader().parseAsync(out.buffer, '');
}
const [figGLTF, anatGLTF] = await Promise.all(['fig.gltf.json', 'anat.gltf.json'].map(loadModel));
// 解剖：Z-Anatomy（CC BY-SA 4.0），只保留正中一片，跟着少年的坐姿弯曲

// 滚动进度 → 剧情时间：房间崩解速度不变；崩解完先停一段，给城市的虚实转换留出时间；玻璃落下速度不变；切开以后的动作放慢约 1.6 倍
const WARP = [[0, 0], [0.395, 0.548], [0.524, 0.553], [0.592, 0.645], [1, 1]];
const pw = (x, a, b) => { for (let i = 1; i < WARP.length; i++) if (x <= WARP[i][a] || i === WARP.length - 1) { const [p0, p1] = [WARP[i - 1], WARP[i]]; return p0[b] + (p1[b] - p0[b]) * Math.min(1, Math.max(0, (x - p0[a]) / (p1[a] - p0[a]))); } };
export const warp = (t) => pw(t, 0, 1), unwarp = (u) => pw(u, 1, 0);
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const sstep = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;
// 可调参数的默认值在 tune.js（Direct mode 的滑块就是这些）
export { TUNE_DEFAULTS };

export function createPrototype(host, { onState = () => {}, onSelect = () => {}, low = false, tune = {} } = {}) {
  const TN = { ...TUNE_DEFAULTS, ...tune, cams: [...(tune.cams || [])] };
  const renderer = new THREE.WebGLRenderer({ antialias: !low, preserveDrawingBuffer: true });
  let PR = Math.min(devicePixelRatio, low ? 1 : 1.25); renderer.setPixelRatio(PR);
  renderer.localClippingEnabled = true;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  host.appendChild(renderer.domElement); Object.assign(renderer.domElement.style, { width: '100%', height: '100%', display: 'block' }); // 降分辨率时画面仍铺满
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#020402');
  scene.fog = new THREE.Fog('#020402', 8, 20);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  const camera = new THREE.PerspectiveCamera(42, 1, 0.05, 3200);

  // ---------- 程序生成贴图 ----------
  const canvasTex = (w, h, draw, repeat = true) => {
    const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4; return t;
  };
  let sd = 3; const r = () => ((sd = (sd * 16807) % 2147483647) / 2147483647);
  const panelTex = canvasTex(512, 512, (c, w, h) => {
    c.fillStyle = '#d9d2c4'; c.fillRect(0, 0, w, h);
    for (let i = 0; i < 4000; i++) { c.fillStyle = `rgba(${r() > 0.5 ? '60,40,30' : '255,250,240'},${r() * 0.08})`; c.fillRect(r() * w, r() * h, 2 + r() * 6, 2 + r() * 6); }
    c.strokeStyle = 'rgba(40,30,25,.55)'; c.lineWidth = 3;
    for (let i = 0; i <= 4; i++) { c.beginPath(); c.moveTo(0, i * 128); c.lineTo(w, i * 128); c.stroke(); c.beginPath(); c.moveTo(i * 128 + (i % 2) * 64, 0); c.lineTo(i * 128 + (i % 2) * 64, h); c.stroke(); }
    c.fillStyle = 'rgba(40,30,25,.6)'; for (let x = 10; x < w; x += 64) for (let y = 10; y < h; y += 128) { c.beginPath(); c.arc(x, y, 3, 0, 7); c.fill(); }
    c.fillStyle = '#6b6352'; c.fillRect(0, 300, w, 26); c.fillStyle = '#c98a1a'; c.fillRect(0, 330, w, 6);
  });
  const tileTex = canvasTex(256, 256, (c, w, h) => {
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { c.fillStyle = (i + j) % 2 ? '#3a3d38' : '#5c5f58'; c.fillRect(i * 64, j * 64, 64, 64); }
    for (let i = 0; i < 1500; i++) { c.fillStyle = `rgba(0,0,0,${r() * 0.12})`; c.fillRect(r() * w, r() * h, 3, 3); }
  });
  const screenTex = canvasTex(256, 192, (c, w, h) => {
    c.fillStyle = '#0a1a10'; c.fillRect(0, 0, w, h); c.fillStyle = '#7dff9a'; c.font = '15px monospace';
    ['> SELF.SCAN()', '  感知 ....... OK', '  记忆 ....... OK', '  世界 ....... ??', '> RENDER LAYER 4/4', '> _'].forEach((s, i) => c.fillText(s, 10, 24 + i * 28));
  }, false);

  // ---------- 崩解材质 ----------
  const decayVS = `varying vec3 vW; varying vec3 vN; varying vec2 vUv;
  void main(){ vUv=uv; vec4 w=modelMatrix*vec4(position,1.); vW=w.xyz; vN=normalize(mat3(modelMatrix)*normal); gl_Position=projectionMatrix*viewMatrix*w; }`;
  const noiseGLSL = `float h3(vec3 p){ p=fract(p*.3183099+.1); p*=17.; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
  float n3(vec3 x){ vec3 i=floor(x), f=fract(x); f=f*f*(3.-2.*f);
   return mix(mix(mix(h3(i),h3(i+vec3(1,0,0)),f.x),mix(h3(i+vec3(0,1,0)),h3(i+vec3(1,1,0)),f.x),f.y),
              mix(mix(h3(i+vec3(0,0,1)),h3(i+vec3(1,0,1)),f.x),mix(h3(i+vec3(0,1,1)),h3(i+vec3(1,1,1)),f.x),f.y),f.z); }
  // 崩坏从几个“病灶”开始向外蔓延，房间中心最后
  float delayF(vec3 p){
    float d = min(min(length(p-vec3(-4.6,3.2,-3.4)), length(p-vec3(4.8,.6,.8))), min(length(p-vec3(1.2,4.3,-1.5)), length(p-vec3(-3.8,0.,2.6))));
    return clamp(.5*d/5. + .5*(1.-clamp(length(p.xz)/5.2,0.,1.)) + (n3(p*.9)-.5)*.2, 0., 1.);
  }
  float localT(float D, vec3 p){ return clamp(D*1.35 - delayF(p)*.35, 0., 1.); }`;
  const SEEDS = [[-4.6, 3.2, -3.4], [4.8, 0.6, 0.8], [1.2, 4.3, -1.5], [-3.8, 0, 2.6]];
  const delayJS = (p) => { const d = Math.min(...SEEDS.map((q) => Math.hypot(p.x - q[0], p.y - q[1], p.z - q[2]))); return Math.min(1, Math.max(0, 0.5 * d / 5 + 0.5 * (1 - Math.min(1, Math.hypot(p.x, p.z) / 5.2)))); };
  const localJS = (D, dl) => clamp01(D * 1.35 - dl * 0.35);
  const decayFS = `uniform vec3 uColor, uEmisColor; uniform sampler2D uTex; uniform vec2 uTexScale;
  uniform float uD, uFlat, uEmis, uDetail;
  varying vec3 vW; varying vec3 vN; varying vec2 vUv; ${noiseGLSL}
  void main(){
    float o = localT(uD, vW);
    float uDis = uDetail>.5 ? smoothstep(.45,.62,o) : smoothstep(.68,.88,o);
    float n = n3(vW*4.)*.62 + n3(vW*13.)*.38; float th = uDis*1.12-.06;
    if(n < th) discard;
    // 每个位置有自己的崩解时刻（时间差），但每一层都是平滑褪去
    float uTexAmt = 1.-smoothstep(0.,.22,o);
    float uSat = 1.-smoothstep(.22,.42,o);
    float uGrid = smoothstep(.3,.5,o)*(1.-smoothstep(.75,.9,o));
    vec3 fn = normalize(cross(dFdx(vW), dFdy(vW)));
    vec3 N = normalize(mix(normalize(vN), fn, uFlat));
    vec3 L = normalize(vec3(.35,1.,.55)); float dif = max(dot(N,L),0.);
    vec3 Vd = normalize(cameraPosition - vW); float rim = pow(1.-abs(dot(N,Vd)),3.);
    vec3 tx = texture2D(uTex, vUv*uTexScale).rgb;
    vec3 base = mix(uColor, uColor*tx*1.45, uTexAmt);
    float l = dot(base, vec3(.299,.587,.114)); base = mix(vec3(l)*vec3(.45,.85,.55), base, uSat);
    vec3 col = base*(.25+.8*dif) + rim*(1.-uSat)*vec3(.15,1.,.35)*.7;
    vec3 f = abs(fract(vW*5.)-.5)*(1.-abs(N)); float ln = smoothstep(.45,.5,max(max(f.x,f.y),f.z));
    col += ln*uGrid*vec3(.2,1.,.4)*1.4;
    float em = uEmis*mix(1., dot(tx,vec3(.33))*2.2, uTexAmt);
    col += em*uEmisColor;
    float edge = 1.-smoothstep(0.,.018,n-th); col += edge*step(.001,uDis)*vec3(1.,.62,.08)*1.8;
    gl_FragColor = vec4(col,1.);
  }`;
  const decayMat = (color, { tex = panelTex, scale = [1, 1], emis = 0, emisColor = '#7dff9a' } = {}) => new THREE.ShaderMaterial({
    vertexShader: decayVS, fragmentShader: decayFS, side: THREE.DoubleSide,
    uniforms: { uColor: { value: new THREE.Color(color) }, uTex: { value: tex }, uTexScale: { value: new THREE.Vector2(...scale) },
      uD: { value: 0 }, uFlat: { value: 0 }, uDetail: { value: 0 }, uEmis: { value: emis }, uEmisColor: { value: new THREE.Color(emisColor) } },
  });

  // ---------- 复古科幻房间 ----------
  const roomGroup = new THREE.Group(); scene.add(roomGroup);
  const objs = [];
  function add(hi, lo, color, pos, rot = [0, 0, 0], o = {}) {
    const mat = decayMat(color, o);
    const mh = new THREE.Mesh(hi, mat), ml = new THREE.Mesh(lo || hi, mat);
    [mh, ml].forEach((m) => { m.position.set(...pos); m.rotation.set(...rot); if (o.s) m.scale.set(...o.s); roomGroup.add(m); });
    ml.visible = false;
    const wire = new THREE.LineSegments(new THREE.EdgesGeometry(lo || hi, 25), new THREE.LineBasicMaterial({ color: '#39ff7a', transparent: true, opacity: 0 }));
    wire.position.copy(mh.position); wire.rotation.copy(mh.rotation); if (o.s) wire.scale.set(...o.s); roomGroup.add(wire);
    mh.updateMatrixWorld(); hi.computeBoundingBox(); const ctr = hi.boundingBox.getCenter(V()).applyMatrix4(mh.matrixWorld);
    mat.uniforms.uDetail.value = o.detail ? 1 : 0;
    const ob = { mh, ml, wire, mat, delay: delayJS(ctr), detail: !!o.detail, color: new THREE.Color(color) };
    objs.push(ob); return ob;
  }
  const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
  // 墙与拱肋
  add(box(11, 4.6, 0.2), null, '#4a4e48', [0, 2.3, -3.6], [0, 0, 0], { scale: [3, 1.4] });
  add(box(0.2, 4.6, 8), null, '#41453f', [-5.2, 2.3, 0.2], [0, 0, 0], { scale: [2.4, 1.4] });
  add(box(0.2, 4.6, 8), null, '#41453f', [5.2, 2.3, 0.2], [0, 0, 0], { scale: [2.4, 1.4] });
  [-3, -1.5, 0, 1.5, 3].forEach((z) => add(new THREE.TorusGeometry(4.6, 0.09, 18, 120, Math.PI), new THREE.TorusGeometry(4.6, 0.09, 3, 9, Math.PI), '#2c302c', [0, 0, z], [0, 0, 0], { scale: [6, 0.3] }));
  // 舷窗
  add(new THREE.TorusGeometry(0.9, 0.12, 24, 80), new THREE.TorusGeometry(0.9, 0.12, 3, 7), '#5a5d57', [0, 2.4, -3.45]);
  add(new THREE.CircleGeometry(0.85, 64), new THREE.CircleGeometry(0.85, 6), '#061008', [0, 2.4, -3.47], [0, 0, 0], { emis: 0.35, emisColor: '#1d7a3a' });
  // 左侧控制台与显示器
  add(box(2.4, 0.9, 0.9), null, '#b4ad98', [-3.4, 0.45, -2.2]);
  add(box(2.4, 0.12, 0.7), null, '#8f8a78', [-3.4, 0.95, -2.05], [0.45, 0, 0]);
  [-4.1, -3.4, -2.7].forEach((x, i) => {
    add(new THREE.SphereGeometry(0.34, 32, 24), new THREE.SphereGeometry(0.34, 5, 3), '#c4bca4', [x, 1.45, -2.35], [0, 0, 0], { s: [1, 0.85, 0.9] });
    add(new THREE.PlaneGeometry(0.42, 0.32), null, '#203a28', [x, 1.45, -2.03], [-0.05, 0, 0], { tex: screenTex, emis: 1, emisColor: i === 1 ? '#ffb000' : '#39ff7a' });
    for (let k = 0; k < 4; k++) add(new THREE.CylinderGeometry(0.035, 0.035, 0.05, 20), new THREE.CylinderGeometry(0.035, 0.035, 0.05, 4), k % 2 ? '#c98a1a' : '#3a3a36', [x - 0.24 + k * 0.16, 1.0, -1.83], [1.1, 0, 0], { detail: true });
  });
  // 右侧磁带柜
  add(box(1.4, 2.4, 0.6), null, '#2a2925', [3.6, 1.2, -2.6], [0, -0.3, 0], { tex: tileTex, scale: [0.3, 0.3] });
  for (let k = 0; k < 18; k++) add(box(0.18, 0.12, 0.05), null, ['#c98a1a', '#b4ad98', '#1e1e1c'][k % 3], [3.1 + (k % 6) * 0.19 + (k > 11 ? 0.03 : 0), 0.7 + Math.floor(k / 6) * 0.55, -2.15 - (k % 6) * 0.06], [0, -0.3, 0], { detail: true });
  // 弧形落地灯
  const arc = new THREE.CatmullRomCurve3([V(1.9, 0, -0.6), V(1.95, 1.6, -0.5), V(1.5, 2.6, -0.2), V(0.6, 2.5, 0.1)]);
  add(new THREE.TubeGeometry(arc, 64, 0.03, 12), new THREE.TubeGeometry(arc, 5, 0.03, 3), '#c8ccd2', [0, 0, 0], [0, 0, 0], { detail: true });
  add(new THREE.SphereGeometry(0.28, 40, 20, 0, 6.3, 0, 1.6), new THREE.SphereGeometry(0.28, 6, 2, 0, 6.3, 0, 1.6), '#8a8576', [0.6, 2.42, 0.1], [0, 0, 0], { emis: 0.9, emisColor: '#ffa400' });
  add(new THREE.CylinderGeometry(0.25, 0.3, 0.05, 40), new THREE.CylinderGeometry(0.25, 0.3, 0.05, 5), '#c8ccd2', [1.9, 0.025, -0.6]);
  // 地毯与线缆
  add(new THREE.CircleGeometry(1.5, 64), new THREE.CircleGeometry(1.5, 7), '#2b2a24', [0, 0.012, 0.1], [-Math.PI / 2, 0, 0], { scale: [3, 3] });
  [[-2.4, -1.8], [-2.8, -1.7], [2.0, -0.6]].forEach(([x, z], i) => {
    const c = new THREE.CatmullRomCurve3([V(x, 0.03, z), V(x * 0.6, 0.03, z + 0.9 + i * 0.2), V(x * 0.25, 0.03, z + 1.6), V(0, 0.03, 0.3)]);
    add(new THREE.TubeGeometry(c, 60, 0.025, 8), new THREE.TubeGeometry(c, 6, 0.025, 3), i === 2 ? '#8a5a10' : '#151515', [0, 0, 0], [0, 0, 0], { detail: true });
  });
  // 地面：房间消失后变成一望无际的网格，一直延伸到地平线
  const floorMat = new THREE.ShaderMaterial({
    vertexShader: decayVS,
    fragmentShader: `uniform sampler2D uTex; uniform float uD, uShockR, uShockA, uGridB; uniform vec3 uGridC; varying vec3 vW; varying vec3 vN; varying vec2 vUv; ${noiseGLSL}
    float gl(vec2 p, float w){ vec2 f = fwidth(p); vec2 g = abs(fract(p-.5)-.5)/max(f,1e-4); return (1.-min(min(g.x,g.y)/w,1.)) * (1.-smoothstep(.15,.5,max(f.x,f.y))); }
    void main(){ float o = localT(uD, vW);
      float uTexAmt = 1.-smoothstep(.05,.3,o), uSat = 1.-smoothstep(.3,.55,o), uGrid = smoothstep(.5,.85,o); vec3 c = mix(vec3(.2,.22,.2), texture2D(uTex, vW.xz*.5).rgb, uTexAmt);
      float l=dot(c,vec3(.3,.59,.11)); c = mix(vec3(l)*vec3(.2,.42,.27), c, uSat);
      float r = length(vW.xz), dc = length(vW - cameraPosition);
      float fade = 1.-smoothstep(1.5,10.,r); c *= mix(.9, .25+.75*fade, 1.-uSat);
      c = mix(c, c*.04, uGrid);
      // 三层网格：0.5 米细格、4 米主格、32 米大格；越远越淡，但大格一直通到地平线
      float g1 = gl(vW.xz*2., 1.) * (1.-smoothstep(4.,26.,dc));
      float g2 = gl(vW.xz*.25, 1.4) * exp(-dc*.012);
      float g3 = gl(vW.xz/32., 1.8) * exp(-dc*.004);
      vec3 gc = uGridC*uGridB;
      c += uGrid*gc*(g1*.22 + g2*.42 + g3*.32);
      // 脚下一圈微光，远处是绿色的雾，和天空在地平线处接上
      c += uGrid*vec3(.01,.07,.03)*exp(-r*.5);
      c = mix(c, vec3(.004,.022,.01), uGrid*(1.-exp(-dc*.005)));
      float ring = (1.-smoothstep(0.,.08,abs(length(vW.xz-vec2(0.,.1))-uShockR)))*uShockA*(1.-smoothstep(1.,6.,uShockR));
      c += ring*vec3(.6,1.,.95)*1.5;
      gl_FragColor = vec4(c,1.); }`,
    uniforms: { uTex: { value: tileTex }, uD: { value: 0 }, uShockR: { value: 0 }, uShockA: { value: 0 }, uGridC: { value: new THREE.Color(0.2, 1, 0.4) }, uGridB: { value: 1 } },
  });
  // 地面只保留房间这一块；房间外是城市自己的路面，后期同样变成网格
  const floor = new THREE.Mesh(new THREE.CircleGeometry(5.9, 96), floorMat); floor.rotation.x = -Math.PI / 2; scene.add(floor);
  // 天空：没有墙，只有地平线上一道绿色的辉光
  const skyMat = new THREE.ShaderMaterial({ side: THREE.BackSide, depthWrite: false, fog: false, uniforms: { uOp: { value: 0 } },
    vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: `uniform float uOp; varying vec3 vP; void main(){ float y = normalize(vP).y;
      vec3 c = vec3(.004,.006,.006) + vec3(.014,.026,.022)*exp(-max(y,0.)*10.) + vec3(.03,.05,.045)*exp(-abs(y)*60.);
      gl_FragColor = vec4(mix(vec3(.008,.016,.008), c, uOp), 1.); }` });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(3000, 32, 16), skyMat); sky.renderOrder = -1; scene.add(sky);

  // ---------- 粒子：从房间表面采样，崩解时脱离 ----------
  roomGroup.updateMatrixWorld(true);
  // 崩解时脱离表面的程序粒子（发光）
  const P2 = { flake: { p: [], a: [], r: [], c: [] }, glow: { p: [], a: [], r: [], c: [] } };
  objs.forEach((o) => {
    const g = o.mh.geometry, pos = g.attributes.position, idx = g.index, m = o.mh.matrixWorld;
    g.computeBoundingBox(); const sz = g.boundingBox.getSize(V()); const sc = o.mh.scale;
    const n = Math.round(Math.min(1400, 40 + (sz.x * sc.x + sz.y * sc.y + sz.z * sc.z) * (o.detail ? 60 : 110)) * (low ? 0.4 : 1));
    const tri = idx ? idx.count / 3 : pos.count / 3, a = V(), b = V(), c = V();
    for (let i = 0; i < n; i++) {
      const t = (Math.random() * tri) | 0, k = (j) => (idx ? idx.getX(t * 3 + j) : t * 3 + j);
      a.fromBufferAttribute(pos, k(0)); b.fromBufferAttribute(pos, k(1)); c.fromBufferAttribute(pos, k(2));
      let u = Math.random(), v = Math.random(); if (u + v > 1) { u = 1 - u; v = 1 - v; }
      const p = a.clone().addScaledVector(b.clone().sub(a), u).addScaledVector(c.clone().sub(a), v).applyMatrix4(m);
      const flake = false, T2 = flake ? P2.flake : P2.glow;
      T2.p.push(p.x, p.y, p.z); T2.r.push(Math.random());
      T2.a.push(flake ? 0.06 + Math.random() * 0.3 : (o.detail ? 0.45 : 0.72), flake ? 0.4 : 0.22);
      const col = o.color.clone().multiplyScalar(0.7 + Math.random() * 0.5); T2.c.push(col.r, col.g, col.b);
    }
  });
  const pVS = `attribute vec2 aInfo; attribute float aRnd; attribute vec3 aCol; uniform float uT,uTime,uPx,uFlake; varying float vA; varying float vR; varying vec3 vC; varying float vAng;
    ${noiseGLSL}
    void main(){ float ot = clamp(uT*1.35 - delayF(position)*.35, 0., 1.); float p = clamp((ot - aInfo.x - aRnd*.06)/aInfo.y, 0., 1.);
      vec3 q = position;
      if(uFlake>.5){ q.y += p*(0.6+aRnd*1.8) + p*p*.8; q.x += sin(uTime*.9+aRnd*50.)*p*.5 + p*.3; q.z += cos(uTime*.7+aRnd*30.)*p*.4;
        vA = smoothstep(0.,.04,p)*(1.-smoothstep(.6,1.,p)); vAng = uTime*(1.+aRnd*3.)+aRnd*20.; }
      else { q.y += p*p*(1.6+aRnd*2.2); q.x += sin(uTime*.7+aRnd*40.)*p*.35; q.z += cos(uTime*.6+aRnd*30.)*p*.35;
        vA = smoothstep(0.,.08,p)*(1.-smoothstep(.55,1.,p)); vAng = 0.; }
      vR = aRnd; vC = aCol;
      vec4 mv = viewMatrix*vec4(q,1.); gl_PointSize = (uFlake>.5 ? (5.+aRnd*9.) : (2.+aRnd*3.))*uPx*(4./-mv.z); gl_Position = projectionMatrix*mv; }`;
  const mkPoints = (T2, flake) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(T2.p, 3));
    g.setAttribute('aInfo', new THREE.Float32BufferAttribute(T2.a, 2));
    g.setAttribute('aRnd', new THREE.Float32BufferAttribute(T2.r, 1));
    g.setAttribute('aCol', new THREE.Float32BufferAttribute(T2.c, 3));
    const m = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: flake ? THREE.NormalBlending : THREE.AdditiveBlending,
      uniforms: { uT: { value: 0 }, uTime: { value: 0 }, uPx: { value: renderer.getPixelRatio() }, uFlake: { value: flake ? 1 : 0 } },
      vertexShader: pVS,
      fragmentShader: flake
        ? `varying float vA; varying float vR; varying vec3 vC; varying float vAng; void main(){
            vec2 q = gl_PointCoord-.5; float cs=cos(vAng), sn=sin(vAng); q = mat2(cs,-sn,sn,cs)*q; q.y *= 1.+.8*sin(vAng*.7);
            float e = max(abs(q.x)*1.2, abs(q.y)); if(e>.42) discard;
            float burn = smoothstep(.28,.42,e); vec3 c = mix(vC, vec3(.06,.03,.02), burn*.8) + burn*vec3(1.,.45,.12)*.9*(1.-smoothstep(.38,.42,e));
            gl_FragColor = vec4(c, vA*.95); }`
        : `varying float vA; varying float vR; void main(){ float d=length(gl_PointCoord-.5); if(d>.5) discard;
            vec3 c = vR<.7 ? vec3(.25,1.,.45) : (vR<.9 ? vec3(.6,1.,.6) : vec3(1.,.65,.1)); gl_FragColor = vec4(c*1.6, vA*(1.-d*2.)); }`,
    });
    scene.add(new THREE.Points(g, m)); return m;
  };
  const pMats = [mkPoints(P2.glow, false)];

  // ---------- 代码雨：散落在无限远处、高低不一的字符柱，像整个世界都由代码组成 ----------
  const atlasC = document.createElement('canvas'); atlasC.width = atlasC.height = 1024;
  { const g = atlasC.getContext('2d'), chars = 'ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜｦﾝ0123456789Z:.=*+-<>¦|ΣΔ感知真假我嵌切面光';
    g.fillStyle = '#000'; g.fillRect(0, 0, 1024, 1024); g.fillStyle = '#fff'; g.font = 'bold 50px monospace'; g.textAlign = 'center'; g.textBaseline = 'middle';
    for (let k = 0; k < 256; k++) { g.save(); g.translate((k % 16) * 64 + 32, ((k / 16) | 0) * 64 + 34); if (k % 3 !== 2) g.scale(-1, 1); g.fillText(chars[k % chars.length], 0, 0); g.restore(); } }
  const atlas = new THREE.CanvasTexture(atlasC); atlas.minFilter = THREE.LinearMipmapLinearFilter; atlas.anisotropy = 4;
  const RN = low ? 60 : 150, rPos = [], rSize = [], rRnd = [];
  for (let k = 0; k < RN; k++) {
    let r = 8 + Math.pow(Math.random(), 1.3) * 48; const a = Math.random() * Math.PI * 2; const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (z > -2 && r < 18) { k--; continue; } // 镜头一侧近处不放，免得挡住切片
    const cs = 0.3 + r * 0.014, rows = 25 + Math.floor(Math.random() * 70);
    rPos.push(x, -2 + Math.random() * 4, z); rSize.push(cs, cs * rows); rRnd.push(Math.random(), Math.random(), Math.random());
  }
  const rg = new THREE.InstancedBufferGeometry(); const qd = new THREE.PlaneGeometry(1, 1);
  rg.index = qd.index; rg.setAttribute('position', qd.attributes.position); rg.setAttribute('uv', qd.attributes.uv);
  rg.setAttribute('aPos', new THREE.InstancedBufferAttribute(new Float32Array(rPos), 3));
  rg.setAttribute('aSize', new THREE.InstancedBufferAttribute(new Float32Array(rSize), 2));
  rg.setAttribute('aRnd', new THREE.InstancedBufferAttribute(new Float32Array(rRnd), 3));
  rg.instanceCount = RN;
  const rainMat = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uAtlas: { value: atlas }, uTime: { value: 0 }, uOp: { value: 0 } },
    vertexShader: `attribute vec3 aPos; attribute vec2 aSize; attribute vec3 aRnd; varying vec2 vUv; varying vec3 vR; varying float vRows; varying float vDist;
      void main(){ vec3 tc = cameraPosition - aPos; tc.y = 0.; vec3 rt = normalize(vec3(tc.z, 0., -tc.x));
        vec3 p = aPos + rt*position.x*aSize.x + vec3(0., (position.y+.5)*aSize.y, 0.);
        vUv = uv; vR = aRnd; vRows = floor(aSize.y/aSize.x + .5);
        vec4 mv = viewMatrix*vec4(p,1.); vDist = -mv.z; gl_Position = projectionMatrix*mv; }`,
    fragmentShader: `uniform sampler2D uAtlas; uniform float uTime, uOp; varying vec2 vUv; varying vec3 vR; varying float vRows; varying float vDist;
      float hs(float n){ return fract(sin(n)*43758.5453); }
      void main(){ float ry = vUv.y*vRows, row = floor(ry);
        float head = 1. - fract(uTime*(.05+vR.x*.12) + vR.y);           // 雨头从上往下走
        float d = vUv.y - head, L = .25 + vR.z*.6;
        float tr = d < 0. ? 0. : pow(1. - clamp(d/L, 0., 1.), 1.6);
        float isH = step(0., d)*step(d, 1.2/vRows);
        float rate = .3 + hs(row*3.1 + vR.z*17.)*3.;
        float gid = floor(hs(row*1.37 + vR.z*311. + floor(uTime*rate)*7.7)*256.);
        vec2 auv = (vec2(mod(gid,16.), 15. - floor(gid/16.)) + vec2(vUv.x, fract(ry)))/16.;
        float a = texture2D(uAtlas, auv).r * max(tr, isH) * (.25 + .75*tr);
        a *= exp(-vDist*.012) * uOp;
        if (a < .005) discard;
        vec3 col = mix(vec3(.12,1.,.32), vec3(.8,1.,.85), isH);
        gl_FragColor = vec4(col, a); }`,
  });
  const rain = new THREE.Mesh(rg, rainMat); rain.frustumCulled = false; scene.add(rain);
  let rainTick = 0, cityP = 0, cityVis = 0, cityDim = 1;

  // ---------- 虚拟城市（见 city.js）----------
  const CITY = buildCity({ atlas, low, renderer, pixelRatio: renderer.getPixelRatio() }); scene.add(CITY.group);
  CITY.ready.then(() => { dirty = true; });

  // ---------- 少年与椅子（fig.gltf.json：人物 3 块 + 座椅各部件，各自独立的网格和材质） ----------
  const M = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.65, ...o });
  const envBoy = [], envMetal = [];
  function buildFigure() {
    const g = new THREE.Group();
    figGLTF.scene.updateMatrixWorld(true);
    figGLTF.scene.traverse((o) => {
      if (!o.isMesh) return;
      const m = o.clone(); m.applyMatrix4(o.matrixWorld); m.position.set(0, 0, 0); m.rotation.set(0, 0, 0); m.scale.set(1, 1, 1);
      m.geometry = o.geometry.clone().applyMatrix4(o.matrixWorld); m.material = o.material.clone();
      const n = o.name || '', mt = m.material;
      if (n.startsWith('boy_')) {
        m.userData.boy = true; m.userData.solid = n !== 'boy_hair';
        if (n === 'boy_hair') { mt.transparent = false; mt.alphaTest = 0.45; mt.side = THREE.DoubleSide; mt.depthWrite = true; }
        if (n === 'boy_body') mt.side = THREE.DoubleSide;
        mt.envMap = scene.environment; mt.envMapIntensity = TN.figureEnv; envBoy.push(mt);
      } else { m.userData.solid = true; m.userData.chair = true; const metal = n.includes('rail') || n.includes('bar') || n.includes('mount'); mt.envMap = scene.environment; mt.envMapIntensity = metal ? TN.metalEnv : 0.18; if (metal) envMetal.push(mt); if (metal) { mt.roughness = 0.42; mt.color.multiplyScalar(0.5); } }
      g.add(m);
    });
    return g;
  }
  const figure = buildFigure(); scene.add(figure);

  // 灯光
  const hemi = new THREE.HemisphereLight('#bfffcc', '#050805', 0.35); scene.add(hemi);
  const key = new THREE.DirectionalLight('#d8ffe0', 0.55); key.position.set(2, 5, 3); scene.add(key);
  const lamp = new THREE.PointLight('#ffa400', 3, 6, 1.5);
  const crt = new THREE.PointLight('#39ff7a', 5, 7, 1.4); crt.position.set(-3.2, 1.5, -1.4); scene.add(crt); lamp.position.set(0.6, 2.2, 0.15); scene.add(lamp);
  const rimC = new THREE.PointLight('#39ff7a', 0, 8, 1.2); rimC.position.set(-2.5, 1.6, -1.5); scene.add(rimC);
  const rimM = new THREE.PointLight('#ffa400', 0, 8, 1.2); rimM.position.set(2.5, 1.2, 1.5); scene.add(rimM);

  // ---------- 切片 ----------
  const N = SECTIONS.length, W0 = -0.245, SW = 0.07, B = Array.from({ length: N + 1 }, (_, i) => W0 + i * SW);
  const CY = 0.8, CZ = 0.1, FR = 1.7;
  const maskCam = new THREE.OrthographicCamera(-FR / 2, FR / 2, FR / 2, -FR / 2, 0.1, 20);
  maskCam.position.set(-6, CY, CZ); maskCam.lookAt(0, CY, CZ);
  const TH = 0.0175; // 玻璃厚度；玻璃就占在切口里，切片组宽度 = 切口间距
  const PY = 1.05; // 玻璃高 2.1，中心 1.05 → 底边正好落在地面
  const edgeMat = new THREE.MeshStandardMaterial({ color: '#2c3a33', transparent: true, opacity: 0.7, roughness: 0.25, metalness: 0.1 }); // 玻璃侧边：不发光
  const glassMat = () => new THREE.MeshStandardMaterial({ color: '#56625c', transparent: true, opacity: 0.03, roughness: 0.1, metalness: 0, envMapIntensity: 0.12, side: THREE.DoubleSide, depthWrite: false });
  const edgeGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(TH, 2.1, 1.95));
  const paneMetal = new THREE.MeshStandardMaterial({ color: '#4a524e', metalness: 0.5, roughness: 0.6 }); // 玻璃夹具：哑光，不反光
  function makePane(edgeColor = '#8a9b92') {
    const g = new THREE.Group();
    const gm = glassMat(), em = edgeMat.clone(), m = new THREE.Mesh(new THREE.BoxGeometry(TH, 2.1, 1.95), [gm, gm, em, em, em, em]); g.add(m);
    const e = new THREE.LineSegments(edgeGeo, new THREE.LineBasicMaterial({ color: edgeColor, transparent: true, opacity: 0.3 })); g.add(e);
    const clamp = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.14, 0.42), paneMetal); clamp.position.y = 1.1; g.add(clamp);
    [-0.6, 0.6].forEach((z) => { const bolt = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, TH + 0.03, 12), paneMetal); bolt.rotation.z = Math.PI / 2; bolt.position.set(0, 0.98, z); g.add(bolt); });
    g.userData = { glass: m, edge: e, mats: [[gm, gm.opacity], [em, em.opacity], [e.material, e.material.opacity]] }; return g;
  }
  // 切面：不发光，直接显示材料本身的颜色（像真实的切片标本）。悬停时只稍微提亮一点
  const capMat = (mask, design, ghost = 0, fill = null) => new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { uMask: { value: mask }, uDesign: { value: design }, uReveal: { value: 0 }, uHover: { value: 0 }, uGhost: { value: ghost },
      uFill: { value: new THREE.Color(fill || '#000') }, uHasFill: { value: fill ? 1 : 0 } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: `uniform sampler2D uMask,uDesign; uniform float uReveal,uHover,uGhost,uHasFill; uniform vec3 uFill; varying vec2 vUv;
    void main(){ float m = texture2D(uMask,vUv).r; float o=.003;
      float mn = min(min(texture2D(uMask,vUv+vec2(o,0)).r,texture2D(uMask,vUv-vec2(o,0)).r),min(texture2D(uMask,vUv+vec2(0,o)).r,texture2D(uMask,vUv-vec2(0,o)).r));
      float edge = clamp(m-mn,0.,1.); vec4 dd = texture2D(uDesign,vUv); vec3 d = uHasFill>0. ? mix(uFill, dd.rgb, dd.a) : dd.rgb;
      vec3 c = uGhost>0. ? vec3(.4,1.,.5) : d*mix(.72,.85,uHover)*(1.-edge*.45);
      float a = (uGhost>0. ? m*uGhost : m) * uReveal; if(a<.01) discard; gl_FragColor = vec4(c, a); }`,
  });
  function cloneClipped(planesLocal) {
    const g = figure.clone(true), world = planesLocal.map((p) => p.clone());
    g.traverse((o) => { if (o.isMesh) { o.material = o.material.clone(); o.material.clippingPlanes = world; o.material.side = THREE.DoubleSide; } });
    return { g, local: planesLocal, world };
  }
  // 截面判断（绕数法）：从切口往里看，数一数每个点后面有多少层“背面”和“正面”。背面比正面多，这个点就在身体里面。
  // 比只看第一层更稳：手臂贴着胸口、手指碰到下巴这类互相穿插的地方，也不会漏成空洞。
  const windMat = (planes) => { const m = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, clippingPlanes: planes, depthTest: false, depthWrite: false, transparent: true, forceSinglePass: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendEquation: THREE.AddEquation });
    m.onBeforeCompile = (sh) => { sh.fragmentShader = sh.fragmentShader.replace('#include <dithering_fragment>', '#include <dithering_fragment>\n gl_FragColor = gl_FrontFacing ? vec4(0., 1./255., 0., 0.) : vec4(1./255., 0., 0., 0.);'); };
    m.customProgramCacheKey = () => 'wind'; return m; };
  const resolveMat = new THREE.ShaderMaterial({ transparent: true, depthTest: false, depthWrite: false,
    uniforms: { tCount: { value: null }, uColor: { value: new THREE.Color() }, uGrain: { value: 0 } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
    fragmentShader: `uniform sampler2D tCount; uniform vec3 uColor; uniform float uGrain; varying vec2 vUv;
      void main(){ vec4 c = texture2D(tCount, vUv); if (c.r - c.g < .5/255.) discard;
        float gn = fract(sin(dot(floor(gl_FragCoord.xy/1.5), vec2(12.9898,78.233)))*43758.5453);
        gl_FragColor = vec4(uColor*mix(1., .85 + .3*gn, uGrain), 1.); }` });
  const resolveScene = new THREE.Scene(), resolveCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  resolveScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), resolveMat));
  const windScene = new THREE.Scene();
  // 把 meshes 在切口 a 处的截面，用颜色 hex 画进 target（已有内容保留，叠在上面）
  function drawSection(meshes, planes, countRT, target, hex, grain) {
    windScene.clear(); const wm = windMat(planes); meshes.forEach((m) => { const c = m.clone(); c.material = wm; windScene.add(c); });
    const ac = renderer.autoClear; renderer.autoClear = false;
    renderer.setRenderTarget(countRT); renderer.setClearColor(0x000000, 0); renderer.clear(true, true, true); renderer.render(windScene, maskCam);
    resolveMat.uniforms.tCount.value = countRT.texture; resolveMat.uniforms.uColor.value.set(hex); resolveMat.uniforms.uGrain.value = grain;
    renderer.setRenderTarget(target); renderer.render(resolveScene, resolveCam);
    renderer.autoClear = ac; windScene.clear(); wm.dispose();
  }
  function renderMask(a, b, boyOnly = false) {
    const rt = new THREE.WebGLRenderTarget(512, 512), cnt = new THREE.WebGLRenderTarget(512, 512), planes = [new THREE.Plane(V(1, 0, 0), -a)];
    renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(true, true, true);
    const ms = []; figure.updateMatrixWorld(true);
    figure.traverse((o) => { if (o.isMesh && o.userData.solid && (!boyOnly || o.userData.boy)) { const c = o.clone(); c.matrix.copy(o.matrixWorld); c.matrixAutoUpdate = false; ms.push(c); } });
    drawSection(ms, planes, cnt, rt, '#ffffff', 0);
    renderer.setRenderTarget(null); cnt.dispose();
    return boyOnly ? fillHoles(rt) : rt.texture;
  }
  // 补洞：切面上被身体四面围住的空隙（比如手托下巴时手和脖子之间）也算实心
  function fillHoles(rt) {
    const W = rt.width, buf = new Uint8Array(W * W * 4); renderer.readRenderTargetPixels(rt, 0, 0, W, W, buf);
    const out = new Uint8Array(W * W), seen = new Uint8Array(W * W), st = [];
    for (let k = 0; k < W * W; k++) out[k] = buf[k * 4] > 127 ? 255 : 0;
    for (let k = 0; k < W; k++) st.push(k, W * (W - 1) + k, k * W, k * W + W - 1);
    while (st.length) { const k = st.pop(); if (seen[k] || out[k]) continue; seen[k] = 1; const x = k % W, y = (k / W) | 0;
      if (x > 0) st.push(k - 1); if (x < W - 1) st.push(k + 1); if (y > 0) st.push(k - W); if (y < W - 1) st.push(k + W); }
    const data = new Uint8Array(W * W * 4);
    for (let k = 0; k < W * W; k++) { const v = out[k] || !seen[k] ? 255 : 0; data[k * 4] = data[k * 4 + 1] = data[k * 4 + 2] = v; data[k * 4 + 3] = 255; }
    rt.dispose(); const tex = new THREE.DataTexture(data, W, W); tex.magFilter = tex.minFilter = THREE.LinearFilter; tex.needsUpdate = true; return tex;
  }
  // 切口实心化：从切口看进去看到的是网格背面，把背面画成组织本身的颜色，看起来就是实心截面
  const TISSUE = { bone: '#f2e9d4', cart: '#bcd8dc', heart: '#8a1018', vessel: '#a3121a', lung: '#e3b2b4', liver: '#5e1a12', gut: '#d9a184', organ: '#6e2430', airway: '#eadcc0', brain: '#d9c6c0', flesh: '#8e3b2f' };
  const anatParts = [];
  anatGLTF.scene.traverse((o) => { if (o.isMesh) { o.updateWorldMatrix(true, false); const m = o.clone(); m.applyMatrix4(o.matrixWorld); m.userData.tissue = (o.material.name || 'a_flesh').replace('a_', ''); anatParts.push(m); } });
  // 解剖截面只在“光之体”那一片用：两个切口各一层，在 Blender 里切开并补面得到
  // 解剖截面：每种组织单独算一遍“切口上哪些点在它里面”，按 肌肉 → 肺 → 肠胃 → 肝 → 其他器官 → 心 → 血管 → 大脑 → 软骨 → 骨 的顺序叠起来
  const ORDER = ['lung', 'gut', 'liver', 'organ', 'airway', 'heart', 'vessel', 'brain', 'cart', 'bone'];
  function renderSection(a) {
    const rt = new THREE.WebGLRenderTarget(1024, 1024), cnt = new THREE.WebGLRenderTarget(1024, 1024), planes = [new THREE.Plane(V(1, 0, 0), -a)];
    renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 0); renderer.clear(true, true, true);
    const boyMeshes = []; figure.updateMatrixWorld(true);
    figure.traverse((o) => { if (o.isMesh && o.userData.boy) { const c = o.clone(); c.matrix.copy(o.matrixWorld); c.matrixAutoUpdate = false; boyMeshes.push(c); } });
    drawSection(boyMeshes, planes, cnt, rt, TISSUE.flesh, 1);
    ORDER.forEach((t) => { const ms = anatParts.filter((m) => m.userData.tissue === t); if (ms.length) drawSection(ms, planes, cnt, rt, TISSUE[t], 1); });
    renderer.setRenderTarget(null); cnt.dispose(); return rt.texture;
  }
  const slices = [];
  for (let i = 0; i < N; i++) {
    const a = B[i], b = B[i + 1], cx = (a + b) / 2;
    const pivot = new THREE.Group(); pivot.position.set(cx, CY + 0.15, CZ); scene.add(pivot);
    const content = new THREE.Group(); content.position.set(-cx, -(CY + 0.15), -CZ); pivot.add(content);
    // 物理切法：玻璃本身就是刀。切片组 = [a,b]：左玻璃 [a,a+TH]，身体 [a+TH,b-TH]，右玻璃 [b-TH,b]
    const ia = a + TH, ib = b - TH;
    const cl = cloneClipped([new THREE.Plane(V(1, 0, 0), -ia), new THREE.Plane(V(-1, 0, 0), ib)]); content.add(cl.g);
    const dc = document.createElement('canvas'); dc.width = dc.height = 512;
    let dt;
    if (SECTIONS[i].id === 'light') dt = renderSection(ia); // “光之体”：在切口处实时算出的真实解剖截面
    else { paint(SECTIONS[i].id, dc.getContext('2d'), 512, 512); dt = new THREE.CanvasTexture(dc); dt.colorSpace = THREE.SRGBColorSpace; }
    const cap = new THREE.Mesh(new THREE.PlaneGeometry(FR, FR), capMat(renderMask(ia, ib, SECTIONS[i].id === 'light'), dt, 0, SECTIONS[i].id === 'light' ? TISSUE.flesh : null));
    cap.position.set(ia + 0.0005, CY, CZ); cap.rotation.y = -Math.PI / 2; content.add(cap);
    // 两片玻璃夹住切片；相邻切口处是两片背靠背的玻璃一起落下
    const pane = makePane(); pane.position.set(a + TH / 2, 5, CZ); content.add(pane);
    const pane2 = makePane(); pane2.position.set(b - TH / 2, 5, CZ); content.add(pane2);
    pivot.visible = false;
    slices.push({ pivot, content, cl, cap, pane, pane2, cx, hv: 0, tx: (i - (N - 1) / 2) * 1.05 });
  }
  const leftovers = [
    cloneClipped([new THREE.Plane(V(-1, 0, 0), B[0])]),
    cloneClipped([new THREE.Plane(V(1, 0, 0), -B[N])]),
  ];
  leftovers.forEach((l) => { l.g.visible = false; l.g.traverse((o) => { if (o.isMesh) o.material.transparent = true; }); scene.add(l.g); });
  const rail = new THREE.Mesh(new THREE.BoxGeometry(6.4, 0.05, 0.12), M('#9aa3ad', { metalness: 0.5, roughness: 0.6, emissive: '#39ff7a', emissiveIntensity: 0 }));
  rail.position.set(0, 2.27, CZ); scene.add(rail);

  // ---------- 后期 ----------
  const rtSize = renderer.getDrawingBufferSize(new THREE.Vector2());
  const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(rtSize.x, rtSize.y, { type: THREE.HalfFloatType, samples: low ? 0 : 4 })); // 多重采样抗锯齿，减少远处楼面闪烁
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.8, 0.5, 1.05); if (!low) composer.addPass(bloom);
  composer.addPass(new OutputPass());
  // 显像管：扫描线、轻微色散、噪点、暗角
  const crtPass = new ShaderPass({
    uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uH: { value: 400 }, uScan: { value: 0.06 }, uNoise: { value: 0.014 }, uVig: { value: 1 } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: `uniform sampler2D tDiffuse; uniform float uTime,uH,uScan,uNoise,uVig; varying vec2 vUv;
      void main(){ vec2 uv = vUv; vec2 cc = uv-.5; uv = .5 + cc*(1.+.025*dot(cc,cc));
        vec3 c; c.g = texture2D(tDiffuse, uv).g; c.r = texture2D(tDiffuse, uv+vec2(.0004,0.)).r; c.b = texture2D(tDiffuse, uv-vec2(.0004,0.)).b;
        c *= 1. - uScan + uScan*sin(uv.y*uH*3.14159);
        float n = fract(sin(dot(uv*(uTime+1.), vec2(12.9898,78.233)))*43758.5453); c += (n-.5)*uNoise;
        c *= mix(1., smoothstep(1.05,.3,length(cc)*1.15), uVig);
        c += vec3(.0,.012,.004);
        gl_FragColor = vec4(c,1.); }`,
  });
  composer.addPass(crtPass);

  // ---------- 镜头关键帧 ----------
  const keys = [
    [0, [2.6, 1.75, 6.4], [0, 1.0, 0]], [0.5, [1.0, 1.5, 4.0], [0, 1.0, 0]], [0.6, [1.1, 0.75, 2.7], [0, 1.05, 0]],
    [0.7, [-1.5, 1.15, 3.4], [0, 0.95, 0]], [1, [-4.6, 1.6, 6.0], [-0.35, 0.85, -0.1]],
  ];
  const keys0 = keys.map((k) => [k[0], [...k[1]], [...k[2]]]);
  function retune(patch = {}) {
    Object.assign(TN, patch); if (patch.cams) TN.cams = patch.cams.map((c) => [c[0], [...c[1]], [...c[2]]]);
    renderer.toneMappingExposure = TN.exposure;
    bloom.threshold = TN.bloomThreshold;
    crtPass.uniforms.uScan.value = TN.crtScan; crtPass.uniforms.uNoise.value = TN.crtNoise; crtPass.uniforms.uVig.value = TN.crtVignette;
    envBoy.forEach((m) => (m.envMapIntensity = TN.figureEnv)); envMetal.forEach((m) => (m.envMapIntensity = TN.metalEnv));
    CITY.setVirt(TN.virtRate, TN.virtP);
    floorMat.uniforms.uGridC.value.set(TN.gridColor).multiplyScalar(1 / Math.max(0.01, new THREE.Color(TN.gridColor).g)); floorMat.uniforms.uGridB.value = TN.gridBright;
    slices.forEach((s) => [s.pane, s.pane2].forEach((pn) => { const e = pn.userData.mats[0]; e[0].color.set(TN.glassColor); e[1] = TN.glassOpacity; }));
    keys.length = 0; keys0.forEach((k) => keys.push([k[0], [...k[1]], [...k[2]]]));
    (TN.cams || []).forEach(([u, cp, ct]) => { const i = keys.findIndex((k) => Math.abs(k[0] - u) < 0.006); if (i >= 0) keys[i] = [keys[i][0], [...cp], [...ct]]; else keys.push([u, [...cp], [...ct]]); });
    keys.sort((a, b) => a[0] - b[0]);
    resize(); apply(T);
  }
  function camAt(t) {
    let i = 0; while (i < keys.length - 2 && t > keys[i + 1][0]) i++;
    const [t0, p0, q0] = keys[i], [t1, p1, q1] = keys[i + 1], e = sstep(t0, t1, t);
    return [p0.map((v, k) => lerp(v, p1[k], e)), q0.map((v, k) => lerp(v, q1[k], e))];
  }

  // ---------- 时间轴 ----------
  let T = 0, playing = false, focus = -1, hover = -1, override = null, last = performance.now(), time = 0;
  const mouse = new THREE.Vector2(9, 9), par = new THREE.Vector2(), ray = new THREE.Raycaster();
  const camPos = V(), camTgt = V(), _p = V();
  const ROT = 0; let shake = 0;
  const fallY = (t, s, dur, y0, ye) => { const p = (t - s) / dur; if (p <= 0) return y0; if (p < 1) return y0 - (y0 - ye) * p * p;
    const q = (t - s - dur) / 0.025; return q < 1 ? ye + 0.05 * Math.exp(-q * 5) * Math.abs(Math.sin(q * 10)) : ye; };
  let dirty = true;
  function apply(tIn) {
    dirty = true;
    const t = warp(tIn); // 下面的剧情时间都用 t；城市还原和代码雨直接跟滚动走（tIn），停留段里也在变化
    const D = clamp01(t / 0.55);
    objs.forEach((o) => {
      const ot = localJS(D, o.delay), u = o.mat.uniforms;
      u.uD.value = D;
      u.uFlat.value = sstep(0.45, 0.58, ot);
      const lowNow = ot > 0.55; o.mh.visible = !lowNow; o.ml.visible = lowNow;
      o.wire.material.opacity = o.detail ? 0 : sstep(0.6, 0.72, ot) * (1 - sstep(0.88, 1, ot));
      o.wire.visible = o.wire.material.opacity > 0.01;
    });
    floorMat.uniforms.uD.value = D;
    pMats.forEach((m) => (m.uniforms.uT.value = D));
    rainMat.uniforms.uOp.value = TN.showCode ? sstep(0.62, 0.95, sstep(0.33, 0.97, tIn)) * 0.4 : 0; rain.visible = TN.showCode; skyMat.uniforms.uOp.value = sstep(0.5, 0.9, D); cityVis = sstep(0.3, 0.8, D); cityP = sstep(0.33, 0.9, tIn) * TN.cityEnd;
    scene.fog.near = lerp(9, 14, D) * TN.fogNear; scene.fog.far = lerp(20, 90, D) * TN.fogFar; lamp.intensity = TN.lamp * (1 - sstep(0.7, 0.9, D)) + TN.lamp * 0.5;
    // 切开以后：关掉房间里的显像管绿光和台灯的强光，改用柔和的环境光，玻璃和身体上不再出现发光的高光
    { const q = sstep(0.55, 0.66, t); crt.intensity = TN.crt * (1 - q); lamp.intensity *= 1 - 0.75 * q; hemi.intensity = TN.hemi * (1 + q); key.intensity = TN.key * (1 + 0.36 * q); cityDim = 1 - TN.cityDim * q; } // 人物补光加强时，城市同步压暗，保持背景地位
    rimC.intensity = rimM.intensity = 0; // 身体不打彩色轮廓光，不发光
    const cutDone = t >= 0.645;
    figure.visible = !cutDone;
    shake = 0;
    // 每个切口 k 在 s_k 落下；内侧切口是相邻两片的玻璃背靠背一起落
    const FS = (k) => 0.555 + k * 0.006, FD = 0.035, L0 = FS(0) + FD;
    floorMat.uniforms.uShockR.value = Math.max(0, t - L0) * 90; floorMat.uniforms.uShockA.value = t > L0 ? 1 - sstep(L0, L0 + 0.06, t) : 0;
    for (let k = 0; k <= N; k++) { const dl = t - (FS(k) + FD); if (dl >= 0 && dl < 0.015) shake = Math.max(shake, 1 - dl / 0.015); }
    // 分开：所有组同一缓动、只沿 X 平移。间距单调变大，任何时刻都不会相撞；每组宽度始终等于切口宽度
    const e = sstep(0.68, 0.88, t);
    slices.forEach((s, i) => {
      s.pivot.visible = t > FS(i) - 0.002;
      s.cl.g.visible = cutDone; s.cap.visible = cutDone;
      [[s.pane, i], [s.pane2, i + 1]].forEach(([p, k]) => {
        p.position.y = fallY(t, FS(k), FD, 5, PY); p.visible = t > FS(k) - 0.002;
      });
      s.base = V(lerp(s.cx, s.tx, e), CY + 0.15, CZ); s.baseRot = 0;
      s.cap.material.uniforms.uReveal.value = sstep(0.66, 0.78, t);
    });
    // 切下的两侧余料：原地化成粒子淡出，不移动，在切片开始分开前消失
    leftovers.forEach((l) => { const f = sstep(0.645, 0.675, t); l.g.visible = cutDone && f < 1; l.g.position.set(0, 0, 0);
      l.g.traverse((o) => { if (o.isMesh) o.material.opacity = 1 - f; }); });
    rail.visible = t > 0.6; rail.material.emissiveIntensity = sstep(0.6, 0.7, t) * 0.15;
    const [cp, ct] = override || camAt(t); camPos.set(...cp); camTgt.set(...ct);
    // 停留段：镜头保持在城市出现时的角度不动（按 Leo 的要求）
    onState({ t: tIn, stage: stageOf(t) });
  }
  const stageOf = (t) => (t < 0.03 ? 0 : t < 0.18 ? 1 : t < 0.3 ? 2 : t < 0.42 ? 3 : t < 0.548 ? 4 : t < 0.5535 ? 5 : t < 0.68 ? 6 : 7);

  let VW = 1, VH = 1;
  function resize() { const w = host.clientWidth, h = host.clientHeight; VW = w; VH = h; dirty = true; renderer.setSize(w, h, false); composer.setSize(w, h); camera.aspect = w / h; crtPass.uniforms.uH.value = h / 1.5; camera.fov = w / h < 1 ? 62 : TN.fov; camera.updateProjectionMatrix(); }
  const ro = new ResizeObserver(resize); ro.observe(host); resize();

  let ftAcc = 0, ftN = 0, cursorHover = -2;
  let onScreen = true; const vis = new IntersectionObserver((e) => { onScreen = e[0].isIntersecting; }); vis.observe(host);
  function frame(now) {
    if (!onScreen && !playing) { last = now; raf = requestAnimationFrame(frame); return; }
    const dt = Math.min(0.05, (now - last) / 1000); last = now; time += dt;
    if (playing) { T = Math.min(1, T + dt / 36); if (T >= 1) playing = false; apply(T); }
    pMats.forEach((m) => (m.uniforms.uTime.value = time)); crtPass.uniforms.uTime.value = time % 10;
    ++rainTick; rainMat.uniforms.uTime.value = time; CITY.group.visible = cityVis > 0.001; CITY.update(time, cityP, cityVis * cityDim * TN.cityBright);
    // 悬停与聚焦
    const ready = T > 0.97 && !override;
    if (ready && focus < 0) {
      ray.setFromCamera(mouse, camera);
      const hits = ray.intersectObjects(slices.flatMap((s) => [s.pane.userData.glass, s.pane2.userData.glass]), false);
      hover = hits.length ? slices.findIndex((s) => s.pane.userData.glass === hits[0].object || s.pane2.userData.glass === hits[0].object) : -1;
    } else if (!ready) hover = -1;
    let fp = null, ftg = null; const act = focus >= 0 ? focus : hover;
    slices.forEach((s, i) => {
      const othersDown = slices.every((o, j) => j === i || o.hv < 0.12);
      s.tgt = i === act && othersDown ? 1 : 0; s.hv += (s.tgt - s.hv) * Math.min(1, dt * 7);
      if (!s.base) return;
      const d = _p.copy(camera.position).sub(s.base), face = Math.atan2(d.z, -d.x);
      // 悬停只绕吊轨的竖直轴转，不前移不抬起；限幅保证转开的玻璃碰不到相邻切片
      s.pivot.position.copy(s.base);
      s.pivot.rotation.y = lerp(s.baseRot || 0, Math.max(-1.0, Math.min(1.0, face)), s.hv);
      s.cap.material.uniforms.uHover.value = s.hv;
      const dim = (hover >= 0 || focus >= 0) && i !== hover && i !== focus ? 0.45 : 1;
      s.cap.material.uniforms.uReveal.value = sstep(0.66, 0.78, T) * dim;
      s.pivot.updateMatrixWorld(true); s.cl.world.forEach((w, k) => w.copy(s.cl.local[k]).applyMatrix4(s.content.matrixWorld));
      if (i === focus) { const n = V(-Math.cos(s.pivot.rotation.y), 0, Math.sin(s.pivot.rotation.y)); fp = s.pivot.position.clone().addScaledVector(n, 2.3); fp.y = 1.0; ftg = s.pivot.position.clone(); ftg.y -= 0.12; }
    });
    // 打开切片时降低辉光，避免截面细节被光晕冲淡
    const hvMax = Math.max(...slices.map((s) => s.hv)); bloom.strength = TN.bloom * (1 - 0.625 * hvMax);
    // 打开某一片时，其它切片的玻璃变淡，免得层层绿玻璃挡住视线
    slices.forEach((s) => { const k = (1 - 0.85 * Math.max(0, hvMax - s.hv)) * (1 - 0.6 * s.hv); [s.pane, s.pane2].forEach((p) => p.userData.mats.forEach(([m, o]) => (m.opacity = o * k))); });
    leftovers.forEach((l) => { l.g.updateMatrixWorld(true); l.world.forEach((w, k) => w.copy(l.local[k]).applyMatrix4(l.g.matrixWorld)); });
    par.lerp(mouse.x > 5 ? new THREE.Vector2() : mouse, 0.05);
    const tp = fp || camPos.clone().add(V(par.x * 0.25 + (Math.random() - 0.5) * shake * 0.09, par.y * 0.12 + (Math.random() - 0.5) * shake * 0.09, 0)), tt = ftg || camTgt;
    camera.position.lerp(tp, fp ? 0.06 : 0.25); camera.userData.tgt = (camera.userData.tgt || tt.clone()).lerp(tt, fp ? 0.06 : 0.25);
    const moving = camera.position.distanceToSquared(tp) > 1e-6 || (slices.some((s) => Math.abs(s.hv - (s.tgt || 0)) > 0.002) || (act >= 0 && slices[act].hv < 0.998)) || shake > 0;
    camera.lookAt(camera.userData.tgt);
    // 按需渲染：有变化时每帧画，静止时只为代码雨和粒子以约 20 帧每秒刷新；房间完整且静止时不画
    const ambient = rainMat.uniforms.uOp.value > 0.01 || pMats[0].uniforms.uT.value > 0.05;
    if (dirty || moving || (ambient && rainTick % 3 === 0)) {
      composer.render(); dirty = false;
      // 自适应画质：持续掉帧就降低分辨率，最后关掉泛光
      ftAcc += dt; ftN++;
      if (ftN >= 30) { const avg = ftAcc / ftN; ftAcc = 0; ftN = 0;
        if (avg > 0.045 && PR > 0.6) { PR = Math.max(0.6, PR - 0.2); renderer.setPixelRatio(PR); composer.setPixelRatio(PR); }
        else if (avg > 0.045 && bloom.enabled) bloom.enabled = false; }
    }
    if (cursorHover !== hover) { host.style.cursor = hover >= 0 ? 'pointer' : ''; cursorHover = hover; }
    const showL = T >= 0.9;
    labels.forEach((el, i) => {
      const s = slices[i];
      if (!s.base || !showL) { if (el.style.opacity !== '0') el.style.opacity = 0; return; }
      _p.set(s.pivot.position.x, 2.2, s.pivot.position.z).project(camera);
      el.style.transform = `translate(${((_p.x * 0.5 + 0.5) * VW).toFixed(1)}px,${((-_p.y * 0.5 + 0.5) * VH).toFixed(1)}px) translate(-50%,-100%)`;
      el.style.opacity = focus >= 0 && i !== focus ? 0.25 : 1; el.classList.toggle('on', i === hover || i === focus);
    });
    raf = requestAnimationFrame(frame);
  }
  // HTML 标签
  const labels = SECTIONS.map((s) => { const el = document.createElement('div'); el.className = 'slab'; el.innerHTML = `<b>${s.no}</b><i>${s.name}<span>${s.topic}</span></i>`; host.appendChild(el); return el; });
  host.addEventListener('pointermove', (e) => { const b = host.getBoundingClientRect(); mouse.set(((e.clientX - b.left) / b.width) * 2 - 1, -((e.clientY - b.top) / b.height) * 2 + 1); });
  host.addEventListener('pointerleave', () => mouse.set(9, 9));
  host.addEventListener('click', () => { if (hover >= 0) { focus = hover; onSelect(focus); } });
  retune();
  apply(0); camera.position.copy(camPos); camera.userData.tgt = camTgt.clone();
  let raf = requestAnimationFrame(frame);

  return { cityReady: CITY.ready, cityClay(v) { CITY.setClay(v); dirty = true; },
    setT(t) { playing = false; T = clamp01(t); apply(T); },
    play() { if (T >= 1) T = 0; playing = true; }, pause() { playing = false; }, get playing() { return playing; }, get t() { return T; },
    focus(i) { focus = i; if (i >= 0) { hover = -1; } onSelect(i); },
    view(v) { override = v; apply(T); camera.position.copy(camPos); camera.userData.tgt = camTgt.clone(); },
    snap() { camera.position.copy(camPos); camera.userData.tgt = camTgt.clone(); slices.forEach((s) => (s.hv = s.hv)); },
    canvas: renderer.domElement,
    camera,
    // 屏幕坐标下点中的是哪一片玻璃（Direct mode 的备注用）：切片序号，没点中是 -1
    pick(x, y) {
      const b = host.getBoundingClientRect(), m = new THREE.Vector2(((x - b.left) / b.width) * 2 - 1, -((y - b.top) / b.height) * 2 + 1);
      const r = new THREE.Raycaster(); r.setFromCamera(m, camera);
      const hits = r.intersectObjects(slices.flatMap((s) => [s.pane.userData.glass, s.pane2.userData.glass]), false);
      return hits.length ? slices.findIndex((s) => s.pane.userData.glass === hits[0].object || s.pane2.userData.glass === hits[0].object) : -1;
    },
    get tune() { return TN; },
    retune,
    get keys() { return keys.map((k) => [k[0], [...k[1]], [...k[2]]]); },
    view_() { return override; },
    get t() { return T; },
    storyT: () => warp(T),
    getView() { const g = camera.userData.tgt || camTgt; return [camera.position.toArray().map((v) => +v.toFixed(3)), g.toArray().map((v) => +v.toFixed(3))]; },
    capture(maxW = 960) { composer.render(); const src = renderer.domElement, k = Math.min(1, maxW / src.width), c = document.createElement('canvas'); c.width = Math.round(src.width * k); c.height = Math.round(src.height * k); c.getContext('2d').drawImage(src, 0, 0, c.width, c.height); return c; },

  };
}
