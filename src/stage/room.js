// 房间：城市正中那栋楼的顶层。三面落地玻璃（北、东、西），南面是核心筒的木格栅墙。
// 局部坐标：原点在地板中心，x 向东，z 向南，y 向上，单位米。
import * as THREE from 'three';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { HOME } from './city.js';

const canvasTex = (w, h, draw, { srgb = true, repeat = [1, 1] } = {}) => {
  const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(...repeat); t.anisotropy = 8; return t;
};
let sd = 11; const rr = () => ((sd = (sd * 16807) % 2147483647) / 2147483647);

export function buildRoom({ figure, figPos, figRot, mirror = true }) {
  RectAreaLightUniformsLib.init();
  const { w: W, d: D, h: H } = HOME, group = new THREE.Group();
  group.position.set(HOME.x, HOME.floorY, HOME.z);
  const add = (geo, mat, x, y, z, o = {}) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); if (o.rot) m.rotation.set(...o.rot); m.castShadow = !!o.cast; m.receiveShadow = o.recv !== false; group.add(m); return m; };
  const box = (a, b, c) => new THREE.BoxGeometry(a, b, c);
  const std = (color, roughness, metalness = 0, o = {}) => new THREE.MeshStandardMaterial({ color, roughness, metalness, ...o });

  // ---------- 地面：磨光的深色石材，2.4 米的大板 ----------
  const floorRough = canvasTex(512, 512, (c, w, h) => {
    c.fillStyle = '#3a3a3a'; c.fillRect(0, 0, w, h);
    for (let i = 0; i < 2600; i++) { const v = 40 + rr() * 60; c.fillStyle = `rgba(${v},${v},${v},${0.05 + rr() * 0.1})`; const s = 4 + rr() * 60; c.fillRect(rr() * w, rr() * h, s, s * (0.2 + rr())); }
    c.strokeStyle = '#8a8a8a'; c.lineWidth = 2; c.strokeRect(0, 0, w, h);
  }, { srgb: false, repeat: [W / 2.4, D / 2.4] });
  const floorCol = canvasTex(512, 512, (c, w, h) => {
    c.fillStyle = '#17181a'; c.fillRect(0, 0, w, h);
    for (let i = 0; i < 900; i++) { c.fillStyle = `rgba(${rr() > 0.5 ? '70,72,76' : '4,4,5'},${0.04 + rr() * 0.07})`; const s = 6 + rr() * 90; c.beginPath(); c.ellipse(rr() * w, rr() * h, s, s * (0.15 + rr() * 0.4), rr() * 3, 0, 7); c.fill(); }
    c.strokeStyle = '#08090a'; c.lineWidth = 2; c.strokeRect(0, 0, w, h);
  }, { repeat: [W / 2.4, D / 2.4] });
  const floorMat = new THREE.MeshStandardMaterial({ map: floorCol, roughnessMap: floorRough, roughness: 0.62, metalness: 0, envMapIntensity: mirror ? 0.5 : 1.6 });
  add(new THREE.PlaneGeometry(W, D), floorMat, 0, 0, 0, { rot: [-Math.PI / 2, 0, 0] });
  // 磨光的石材会映出人、椅子和窗外的灯：一层镜面反射加在地面上，越贴着地面看越明显，越远越模糊
  let refl = null;
  if (mirror) {
    refl = new Reflector(new THREE.PlaneGeometry(W, D), { textureWidth: 1024, textureHeight: 1024, clipBias: 0.004, multisample: 0, shader: {
      name: 'FloorMirror',
      uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null }, uStrength: { value: 0.55 } },
      vertexShader: 'uniform mat4 textureMatrix; varying vec4 vUv; varying vec3 vW; void main(){ vUv = textureMatrix*vec4(position, 1.); vec4 w = modelMatrix*vec4(position, 1.); vW = w.xyz; gl_Position = projectionMatrix*viewMatrix*w; }',
      fragmentShader: `uniform sampler2D tDiffuse; uniform float uStrength; varying vec4 vUv; varying vec3 vW;
        void main(){
          vec2 uv = vUv.xy/vUv.w; vec3 v = cameraPosition - vW; float d = length(v);
          float f = .035 + .965*pow(1. - clamp(v.y/d, 0., 1.), 4.);
          vec2 px = vec2(1./1024.)*(1.2 + d*.55);
          vec3 c = texture2D(tDiffuse, uv).rgb*.28;
          c += (texture2D(tDiffuse, uv + px*vec2(1.,.4)).rgb + texture2D(tDiffuse, uv + px*vec2(-1.,-.4)).rgb + texture2D(tDiffuse, uv + px*vec2(.4,-1.)).rgb + texture2D(tDiffuse, uv + px*vec2(-.4,1.)).rgb)*.12;
          c += (texture2D(tDiffuse, uv + px*vec2(2.,1.6)).rgb + texture2D(tDiffuse, uv + px*vec2(-2.,-1.6)).rgb + texture2D(tDiffuse, uv + px*vec2(1.6,-2.)).rgb + texture2D(tDiffuse, uv + px*vec2(-1.6,2.)).rgb)*.06;
          gl_FragColor = vec4(min(c, vec3(4.))*f*uStrength, 1.); }`,
    } });
    refl.rotation.x = -Math.PI / 2; refl.position.y = 0.003; refl.renderOrder = 7;
    Object.assign(refl.material, { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    group.add(refl);
  }

  // ---------- 天花：深色，中间一块吊板，四周一圈暖色灯带 ----------
  const ceilMat = std('#0b0c0d', 0.9);
  add(new THREE.PlaneGeometry(W, D), ceilMat, 0, H, 0, { rot: [Math.PI / 2, 0, 0], recv: false });
  const PW = W - 3.6, PD = D - 3.2;
  add(box(PW, 0.07, PD), std('#111213', 0.8), 0, H - 0.2, 0, { recv: false });
  const strip = new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 0.62, 0.34).multiplyScalar(2.2) });
  for (const [a, b, x, z] of [[PW, 0.02, 0, -PD / 2 - 0.01], [PW, 0.02, 0, PD / 2 + 0.01], [0.02, PD, -PW / 2 - 0.01, 0], [0.02, PD, PW / 2 + 0.01, 0]]) add(box(a, 0.02, b), strip, x, H - 0.15, z, { recv: false });
  // 灯带打在天花上的光晕
  const glowTex = canvasTex(256, 256, (c, w, h) => { const g = c.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2); g.addColorStop(0, 'rgba(255,170,96,.55)'); g.addColorStop(0.35, 'rgba(255,150,80,.18)'); g.addColorStop(1, 'rgba(255,140,70,0)'); c.fillStyle = g; c.fillRect(0, 0, w, h); });
  const glowMat = new THREE.MeshBasicMaterial({ map: glowTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  for (const [a, b, x, z] of [[PW + 1.6, 1.5, 0, -PD / 2], [PW + 1.6, 1.5, 0, PD / 2], [1.5, PD + 1.6, -PW / 2, 0], [1.5, PD + 1.6, PW / 2, 0]]) add(new THREE.PlaneGeometry(a, b), glowMat, x, H - 0.004, z, { rot: [Math.PI / 2, 0, 0], recv: false });

  // 屋面板和楼板的边：从外面看，这是一只玻璃盒子，不是几根悬空的框
  const fascia = std('#343c3b', 0.41, 0.42);
  add(box(W + 0.7, 0.34, D + 0.7), fascia, 0, H + 0.19, 0, { recv: false });
  add(box(W + 0.5, 0.26, D + 0.5), fascia, 0, -0.135, 0, { recv: false });

  // ---------- 南墙：核心筒，深胡桃木竖格栅 + 一道亮着的壁龛 ----------
  const wood = std('#2b1c13', 0.55), woodDark = std('#0a0807', 0.9);
  add(box(W, H, 0.3), woodDark, 0, H / 2, D / 2 + 0.15);
  const nb = Math.floor(W / 0.085), batten = new THREE.InstancedMesh(box(0.042, 1, 0.034), wood, nb * 2); batten.receiveShadow = true;
  { const m = new THREE.Matrix4(), NY0 = 1.05, NY1 = 1.62, NX0 = -4.6, NX1 = -1.2; let k = 0;
    for (let i = 0; i < nb; i++) {
      const x = -W / 2 + 0.04 + i * 0.085, inNiche = x > NX0 && x < NX1;
      const segs = inNiche ? [[0, NY0], [NY1, H]] : [[0, H]];
      for (const [y0, y1] of segs) { m.makeScale(1, y1 - y0, 1); m.setPosition(x, (y0 + y1) / 2, D / 2 - 0.017); batten.setMatrixAt(k++, m); }
    }
    batten.count = k; group.add(batten);
    // 壁龛
    add(box(NX1 - NX0, 0.03, 0.3), wood, (NX0 + NX1) / 2, NY0 - 0.015, D / 2 - 0.12);
    add(new THREE.PlaneGeometry(NX1 - NX0, NY1 - NY0), new THREE.MeshBasicMaterial({ map: canvasTex(8, 64, (c, w, h) => { const g = c.createLinearGradient(0, h, 0, 0); g.addColorStop(0, 'rgb(150,84,40)'); g.addColorStop(0.35, 'rgb(62,34,17)'); g.addColorStop(1, 'rgb(20,11,6)'); c.fillStyle = g; c.fillRect(0, 0, w, h); }) }), (NX0 + NX1) / 2, (NY0 + NY1) / 2, D / 2 - 0.002, { rot: [0, Math.PI, 0], recv: false });
    // 壁龛里的几件东西：一摞书、一只瓶、一个球
    const bookC = ['#1b2420', '#2a1512', '#0f1113', '#3a342a'];
    for (let i = 0; i < 4; i++) add(box(0.22 - i * 0.012, 0.028 + (i % 2) * 0.012, 0.16), std(bookC[i], 0.7), NX0 + 0.5 + (i % 2) * 0.01, NY0 + 0.016 + i * 0.036, D / 2 - 0.13, { cast: true });
    const vase = new THREE.LatheGeometry([[0, 0], [0.05, 0], [0.085, 0.07], [0.07, 0.19], [0.03, 0.27], [0.036, 0.31], [0, 0.31]].map(([x, y]) => new THREE.Vector2(x, y)), 40);
    add(vase, std('#0d1412', 0.25, 0.1), NX0 + 1.75, NY0, D / 2 - 0.13, { cast: true });
    add(new THREE.SphereGeometry(0.075, 40, 24), std('#b7b0a2', 0.35), NX1 - 0.6, NY0 + 0.075, D / 2 - 0.13, { cast: true });
  }
  // 壁龛下面一只矮柜
  add(box(3.0, 0.42, 0.44), wood, -2.9, 0.33, D / 2 - 0.24, { cast: true });
  for (const x of [-4.3, -1.5]) add(box(0.03, 0.12, 0.4), std('#1a1a1a', 0.4, 0.9), x, 0.06, D / 2 - 0.24);

  // 外挑檐的折边、退进的黑色滴水槽和上层压顶。
  const trim = std('#819690', .29, .58), gasket = std('#111315', .74);
  for (const [offset, y, thickness, material] of [
    [.75,H+.065,.029,trim],[.765,H+.127,.052,gasket],[.82,H+.34,.042,trim],
    [.52,-.04,.036,trim],[.56,-.149,.035,gasket],[.62,-.234,.03,trim],
  ]) add(box(W+offset,thickness,D+offset), material, 0,y,0, {recv:false});

  // ---------- 三面玻璃：竖框、上下横框 ----------
  const bronze = std('#3d403f', 0.38, 0.56);
  const glass = new THREE.MeshPhysicalMaterial({ color: '#b9d0ca', roughness: 0.04, metalness: 0, transparent: true, opacity: 0.05, depthWrite: false, envMapIntensity: 1.1, side: THREE.DoubleSide });
  const wall = (len, axis, at) => {
    const n = Math.round(len / 1.63), step = len / n;
    for (let i = 0; i <= n; i++) {
      const u = -len / 2 + i * step;
      // 镜头从中央的双宽玻璃穿过。
      if (axis === 'x' && Math.abs(u) < .01) continue;
      if (axis === 'x') add(box(.026,H,.018), trim, u,H/2,at-.081);
      axis === 'x' ? add(box(0.055, H, 0.15), bronze, u, H / 2, at) : add(box(0.15, H, 0.055), bronze, at, H / 2, u); }
    for (const y of [0.04, H - 0.05]) axis === 'x' ? add(box(len, 0.08, 0.16), bronze, 0, y, at) : add(box(0.16, 0.08, len), bronze, at, y, 0);
    const g = add(new THREE.PlaneGeometry(len, H), glass, axis === 'x' ? 0 : at, H / 2, axis === 'x' ? at : 0, { rot: axis === 'x' ? [0, 0, 0] : [0, Math.PI / 2, 0], recv: false });
    g.renderOrder = 8;
  };
  wall(W, 'x', -D / 2); wall(D, 'z', -W / 2); wall(D, 'z', W / 2);
  // 两根圆柱
  const colMat = std('#1a1b1c', 0.75);
  for (const x of [-W / 2 + 1.5, W / 2 - 1.5]) add(new THREE.CylinderGeometry(0.17, 0.17, H, 40), colMat, x, H / 2, D / 2 - 1.7, { cast: true }); // 靠南墙，不挡玻璃转角

  // ---------- 人和椅子，脚下一块地毯 ----------
  const fg = new THREE.Group(); fg.position.copy(figPos); fg.rotation.y = figRot; fg.add(figure); group.add(fg);
  const rugTex = canvasTex(256, 256, (c, w, h) => { c.fillStyle = '#808080'; c.fillRect(0, 0, w, h); for (let i = 0; i < 9000; i++) { c.fillStyle = `rgba(${rr() > 0.5 ? '255,255,255' : '0,0,0'},${rr() * 0.16})`; c.fillRect(rr() * w, rr() * h, 1.5, 1.5 + rr() * 2); } }, { repeat: [5, 4] });
  const rugMat = std('#ffffff', 0.96, 0, { map: rugTex });
  const rug = add(new THREE.CylinderGeometry(1.75, 1.75, 0.014, 96), rugMat, figPos.x, 0.007, figPos.z + 0.05);
  rug.rotation.y = figRot;
  // 接触阴影：椅子和脚下压一层柔和的暗
  const shadowTex = canvasTex(256, 256, (c, w, h) => { const g = c.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2); g.addColorStop(0, 'rgba(0,0,0,.62)'); g.addColorStop(0.55, 'rgba(0,0,0,.28)'); g.addColorStop(1, 'rgba(0,0,0,0)'); c.fillStyle = g; c.fillRect(0, 0, w, h); });
  const blob = add(new THREE.PlaneGeometry(1.5, 1.7), new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false }), 0, 0.016, 0.12, { rot: [-Math.PI / 2, 0, 0], recv: false });
  group.remove(blob); fg.add(blob);

  // ---------- 落地弧形灯：从人的斜后方伸到头顶 ----------
  const lampG = new THREE.Group(); fg.add(lampG);
  const steel = std('#9a9c9e', 0.3, 1), black = std('#0c0c0d', 0.5, 0.6);
  // 灯座在人的右侧（从镜头看在画面左边，不会和头叠在一起），灯杆划一道弧越过去，灯罩停在人的左前上方：
  // 光从那里落在头顶、肩背和膝上
  const arcPts = [[-1.72, 0.03, 0.12], [-1.75, 1.3, 0.13], [-1.45, 2.2, 0.28], [-0.62, 2.52, 0.62], [0.18, 2.32, 0.9], [0.4, 2.14, 0.96]].map((p) => new THREE.Vector3(...p));
  const arc = new THREE.CatmullRomCurve3(arcPts);
  const stem = new THREE.Mesh(new THREE.TubeGeometry(arc, 90, 0.014, 16), steel); stem.castShadow = true; lampG.add(stem);
  const baseM = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.2, 0.035, 64), black); baseM.position.set(-1.72, 0.018, 0.12); baseM.castShadow = true; lampG.add(baseM);
  const shadeP = arcPts[arcPts.length - 1];
  const shade = new THREE.Mesh(new THREE.SphereGeometry(0.19, 64, 32, 0, Math.PI * 2, 0, Math.PI * 0.5), new THREE.MeshStandardMaterial({ color: '#0e0e0f', roughness: 0.35, metalness: 0.7, side: THREE.DoubleSide }));
  shade.position.copy(shadeP).add(new THREE.Vector3(0, -0.02, 0)); lampG.add(shade);
  const bulb = new THREE.Mesh(new THREE.CircleGeometry(0.175, 48), new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 0.74, 0.46).multiplyScalar(4.5) }));
  bulb.rotation.x = Math.PI / 2; bulb.position.copy(shadeP).add(new THREE.Vector3(0, 0.0, 0)); lampG.add(bulb);

  // 小边几：石面、细钢脚，上面一只杯子和一本书
  const tb = new THREE.Group(); tb.position.set(0.755, 0, -0.183); fg.add(tb);
  const stone = std('#262624', 0.3), tAdd = (geo, mat, x, y, z, cast = true) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = cast; m.receiveShadow = true; tb.add(m); return m; };
  tAdd(new THREE.CylinderGeometry(0.23, 0.23, 0.028, 72), stone, 0, 0.5, 0);
  tAdd(new THREE.CylinderGeometry(0.012, 0.012, 0.49, 20), steel, 0, 0.245, 0);
  tAdd(new THREE.CylinderGeometry(0.15, 0.16, 0.018, 64), black, 0, 0.009, 0);
  const linen = std('#1a2622',.83), paper = std('#baac92',.9);
  for (const y of [.5155,.536]) tAdd(box(.15,.003,.21),linen,-.05,y,.03).rotation.y = .35;
  tAdd(box(.145,.018,.205),paper,-.05,.526,.03).rotation.y = .35;
  tAdd(box(.006,.022,.21),linen,-.118,.526,.055).rotation.y = .35;
  const china = std('#dad6cb',.18);
  const profile = [[0,0],[.025,0],[.026,.003],[.03,.006],[.033,.014],[.039,.073],[.038,.075],[.036,.075],[.035,.073],[.03,.018],[.027,.012],[0,.012]];
  tAdd(new THREE.LatheGeometry(profile.map(v => new THREE.Vector2(...v)),64),china,.095,.514,-.061);
  tAdd(new THREE.CylinderGeometry(.0344,.034,.002,56),std('#201208',.11),.095,.577,-.061);
  const handle = new THREE.CatmullRomCurve3([[.035,.061],[.054,.064],[.061,.052],[.058,.035],[.031,.021]].map(([x,y])=> new THREE.Vector3(x,y,0)));
  tAdd(new THREE.TubeGeometry(handle,20,.0035,8),china,.095,.514,-.061);
  tAdd(new THREE.CylinderGeometry(.228,.225,.006,72),steel,0,.483,0);

  // ---------- 光 ----------
  // 负责人 2026-12-12 定的亮度：试过把天花灯带压暗、只留灯下一圈光的版本，负责人说太暗，要回这一版。不要再往暗里调
  const KEY = 5.2, COVE = 1.5, SKY = 0.55, RIM = 20, NICHE = 2.2;
  // 主光：弧形灯的暖光，从头顶偏前打下来，投影
  const key = new THREE.SpotLight('#ffe4c8', KEY, 9, 0.68, 0.75, 1.6);
  key.position.copy(shadeP).add(new THREE.Vector3(0, -0.05, 0)); key.target.position.set(0.04, 0.7, 0.36);
  key.castShadow = true; key.shadow.mapSize.set(2048, 2048); key.shadow.camera.near = 0.3; key.shadow.camera.far = 6; key.shadow.bias = -0.0006; key.shadow.normalBias = 0.012; key.shadow.radius = 5;
  lampG.add(key, key.target);
  // 天花灯带的柔光（面光源：在磨光的地面上留下一块柔和的高光）
  const cove = new THREE.RectAreaLight('#ffbf8a', COVE, PW, PD); cove.position.set(0, H - 0.21, 0); cove.rotation.x = -Math.PI / 2; group.add(cove);
  // 窗外城市的冷光
  const sky = new THREE.HemisphereLight('#4c6a74', '#120f0c', SKY); group.add(sky);
  // 轮廓光：窄窄一束，只打在人身上。用平行光的话，磨光的地面会把它映成一大团眩光
  const rim = new THREE.SpotLight('#7fb8ac', RIM, 12, 0.2, 0.7, 2); rim.position.set(-5.4, 2.7, -4.3); rim.target.position.set(figPos.x, 0.95, figPos.z); group.add(rim, rim.target);
  const niche = new THREE.PointLight('#ff9a52', NICHE, 5, 1.8); niche.position.set(-2.9, 1.35, D / 2 - 0.5); group.add(niche);

  // 远看时楼顶那一点暖光
  const haloTex = canvasTex(128, 128, (c, w, h) => { const g = c.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2); g.addColorStop(0, 'rgba(255,214,170,1)'); g.addColorStop(0.25, 'rgba(255,170,100,.4)'); g.addColorStop(1, 'rgba(255,150,80,0)'); c.fillStyle = g; c.fillRect(0, 0, w, h); });
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: haloTex, transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, opacity: 0 }));
  halo.position.set(0, H * 0.5, 0); halo.scale.setScalar(70); halo.renderOrder = 9; group.add(halo);

  const lights = [[key, KEY], [cove, COVE], [sky, SKY], [rim, RIM], [niche, NICHE]];
  let haloK = 0;
  return {
    group, key, halo, floorMat, glass,
    // Direct 的「房间」里的颜色和塔顶的光晕。地毯的贴图是中灰（线性 0.216），颜色乘回去
    retune(tune) {
      stone.color.set(tune.tableColor); rugMat.color.set(tune.rugColor).multiplyScalar(1 / 0.216); haloK = tune.towerGlow;
    },
    setEnv(tex) { group.traverse((o) => { if (o.isMesh && o.material && 'envMap' in o.material && !o.material.isMeshBasicMaterial) { const ms = Array.isArray(o.material) ? o.material : [o.material]; ms.forEach((m) => { m.envMap = tex; m.needsUpdate = true; }); } }); },
    // k：房间的灯亮多少（扫描波一出发就灭）；dist：镜头离房间多远
    setLevel(k, dist, tune) {
      const lv = { key: tune.lampKey, cove: tune.lampCove, sky: tune.roomSky, rim: tune.roomRim, niche: tune.roomNiche ?? 1 };
      key.intensity = KEY * k * lv.key; cove.intensity = COVE * k * lv.cove; sky.intensity = SKY * lv.sky * (0.25 + 0.75 * k); rim.intensity = RIM * lv.rim * k; niche.intensity = NICHE * k * lv.niche;
      strip.color.setRGB(1, 0.62, 0.34).multiplyScalar(2.2 * k); bulb.material.color.setRGB(1, 0.74, 0.46).multiplyScalar(4.5 * k);
      if (refl) refl.visible = dist < 45 && k > 0.02;
      // 远看时塔顶的一团暖光。负责人不要这个额外的灯光（备注 2），默认关掉；房间自己的灯从窗里看得见
      halo.material.opacity = haloK * k * Math.min(1, Math.max(0, (dist - 200) / 700)) * 0.5; halo.scale.setScalar(15 + Math.min(dist, 900) * 0.014); halo.visible = haloK > 0.001;
    },
    lights,
  };
}
