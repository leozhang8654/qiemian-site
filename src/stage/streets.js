import { GB, MAT, rng } from './citygeo.js';

// 大道与环路的断面。沿用地面材质和扫描波，不另加一层透明路面。
// style 存道路总宽，横坐标以中央分隔带为零，纵坐标从最近的路口边缘起算，单位米。
export const STREET_GLSL = /* glsl */ `
float paintLine(float d, float width, float px){
  return clamp((width*.5 - d)/px + .5, 0., min(1., width/px));
}
vec3 streetSurface(float id, float width, float across, float along, float ao, vec3 lm, vec3 lamp, float lit){
  float concrete = id == 10. ? .068 : id == 11. ? .135 : id == 12. ? .092 : .038;
  float variation = .75 + .5*vn2(vWP.xz*.069);
  vec3 sky = vec3(.075,.11,.16), pool = lamp*lit*lm.r;
  if(width==48.){
    // 车厢的外壳沿曲线展开，里程坐标控制两列车，时间冻结时列车也会静止。
    float phase=mod(along-sign(across)*uTime*18.+(across<0.?30.:200.),920.);
    if(phase>119. || mod(phase,20.)>19.5) discard;
    float pane=1.-smoothstep(.84,1.,abs(mod(phase,2.45)-1.22));
    float stripe=smoothstep(17.,17.35,vWP.y)*(1.-smoothstep(18.7,19.,vWP.y));
    float nose=1.-smoothstep(0.,2.,min(phase,119.-phase));
    return vec3(.075,.12,.13)*ao + lit*(vec3(.8,.97,.82)*stripe*pane + vec3(.92,.65,.39)*nose);
  }
  if(width==47.){
    float x=abs(across);
    float nearRail=1.-smoothstep(.08,.32,abs(abs(x-2.5)-.72));
    float marker=step(.94,fract(along/16.));
    vec3 track=vec3(.017,.029,.03)*ao + sky*nearRail*.6;
    if(ao>.5 && ao<.75) track+=lit*vec3(.69,.84,.68)*(.32+.85*marker);
    return track;
  }
  if(id != 9. || width < 2.){
    if(id == 10. && width == 1.){
      float foliage = .46 + .82*vn2(vWP.xz*1.35);
      return vec3(.039,.072,.049)*(sky + pool)*ao*foliage;
    }
    // 小街、庭院、停车坪和广场。车行道两侧有路缘和人行道的反差。
    vec3 base = concrete*(sky + pool*1.65)*variation;
    return base*(.55 + .45*ao) + pool*lm.r*.017;
  }
  float x = abs(across), px = max(fwidth(across), .025), py = max(fwidth(along), .025);
  float lanes = width >= 28. ? 3. : 2.;
  float island = width>40.?6.1:width >= 30. ? 1.55 : .85;
  float lane = width >= 30. ? 3.62 : 3.38;
  float edge = island + lane*lanes;
  float ix = smoothstep(-py*.5, py*.5, along);
  float verge = smoothstep(edge - .5*px, edge + .5*px, x)*ix;
  float median = (1. - smoothstep(island - px*.5, island + px*.5, x))*ix;
  float withinLane = (x - island)/lane, track = abs(fract(withinLane) - .5);
  float asphalt = .055 + .022*exp(-pow(abs(track - .27)*9., 2.))*(1. - smoothstep(.5, 2., px));
  float surface = mix(mix(asphalt, .115, verge), .061, median);
  // 通行方向分隔带、虚实线、停止线、斑马线。按足迹积分，远景不闪。
  float outer = paintLine(abs(x - edge + .22), .27, px);
  float inside = paintLine(abs(x - island - .25), .25, px);
  float stripe = paintLine(abs(x - island - lane), .26, px);
  if(lanes > 2.) stripe += paintLine(abs(x - island - 2.*lane), .26, px);
  float dash = mix(paintLine(abs(fract(along/10.) - .5)*10., 3.8, py), .38, smoothstep(3., 9., py));
  float lanePaint = outer + stripe*mix(1., dash, smoothstep(15., 22., along));
  float zebras = mix(paintLine(abs(fract(x/1.45)-.5)*1.45, .65, px), .44, smoothstep(.6, 1.35, px));
  float crossing = zebras*paintLine(abs(along - 2.9), 3.8, py) + paintLine(abs(along - 6.1), .52, py);
  vec3 mark = vec3(.62,.65,.63)*(lanePaint*smoothstep(4., 7., along) + crossing*(1.-verge)*(1.-median));
  mark += vec3(.86,.54,.2)*inside;
  mark *= 2.*ao*ix*(1. - smoothstep(2.1, 6., px));
  // 路灯在潮湿的车辙上拉长，顺逆向车道分别接住尾灯和前灯。
  vec3 wet=vec3(0.);
  if(width>=28.){
    float bright=width>40.?1.:.29;
    float laneK=exp(-track*track*12.)*(1.-median)*(1.-verge);
    float streak=.14+pow(vn2(vec2(floor(withinLane),length(vWP.xz)*.034)),3.);
    vec3 traffic=across>0.?vec3(.92,1.,.89):vec3(1.,.21,.054);
    wet=bright*(pool*.31+lit*traffic*streak*laneK*.65);
  }
  return wet + surface*(sky + pool*2.2)*variation + mark*(sky + pool*1.85) + pool*lm.r*.03;
}
`;

const TAU = Math.PI * 2;
const polar = (r, a) => [r * Math.cos(a), r * Math.sin(a)];
const distance = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);

// 环路自身并非正圆。用极坐标解出每一个实际路口，再把这个点同时插进两条路。
// 放射支路由所在环线起步，避免起点穿进上一街区，或与环线之间留下空地。
export function planStreets({ rings, ringR, radials, radA, RMAX }) {
  const loops = rings.slice(0, -1).map((r, k) => {
    const count = Math.max(k ? 72 : 40, Math.ceil(TAU*r/77));
    const nodes = Array.from({ length: count }, (_, i) => {
      const u = TAU*i/count;
      return { u, p: polar(ringR(k, u), u) };
    });
    return { nodes, loop: true, w: k ? 26 : 24 };
  });
  const rays = radials.map((rd) => {
    const nodes = [];
    for (let k = rd.from; k < loops.length; k++) {
      let r = rings[k];
      for (let j = 0; j < 6; j++) r = ringR(k, radA(rd, r));
      const a = radA(rd, r), p = polar(r, a), ring = loops[k];
      ring.nodes.push({ u: (a + TAU) % TAU, p, cut: rd.w/2 + .6 });
      nodes.push({ u: r, p, cut: ring.w/2 + .6 });
    }
    for (let r = nodes[0].u + 76; r < RMAX - 24; r += 76) nodes.push({ u: r, p: polar(r, radA(rd, r)) });
    nodes.push({ u: RMAX, p: polar(RMAX, radA(rd, RMAX)) });
    return { nodes, loop: false, w: rd.w };
  });
  return [...loops, ...rays].map(centerline);
}

function centerline({ nodes, loop, w }) {
  nodes.sort((a, b) => a.u - b.u);
  if (loop) {
    const i = nodes.findIndex((n) => n.cut);
    nodes = [...nodes.slice(i), ...nodes.slice(0, i), nodes[i]];
  }
  const cuts = nodes.filter((n) => n.cut);
  nodes = nodes.filter((n) => n.cut || cuts.every((c) => distance(n.p, c.p) > 8));
  const pts = nodes.map((n) => n.p);
  let end = 0;
  const turns = pts.slice(1).map((p, i) => {
    const q = pts[i], len = distance(p, q);
    nodes[i].s = end; end += len;
    return [(q[1] - p[1])/len, (p[0] - q[0])/len];
  });
  // 闭环首尾结点共用坐标，但里程独立。
  nodes[nodes.length - 1] = { ...nodes.at(-1), s: end };
  const junctions = nodes.filter((n) => n.cut);
  const along = (s) => {
    let d = Infinity;
    for (const c of junctions) d = Math.min(d, Math.abs(c.s - s) - c.cut);
    return d;
  };
  // 斜接两段的法线，保持道路净宽，不在弯角漏出裂缝。
  const normals = pts.map((_, i) => {
    const a = turns[i-1] || (loop ? turns.at(-1) : turns[0]);
    const b = turns[i] || (loop ? turns[0] : turns.at(-1));
    const m = 1 + a[0]*b[0] + a[1]*b[1];
    return [(a[0]+b[0])/m, (a[1]+b[1])/m];
  });
  const at = (s) => {
    let a = 0, b = nodes.length - 1;
    while (b - a > 1) {
      const m = (a + b) >> 1;
      if (nodes[m].s < s) a = m; else b = m;
    }
    const t = (s - nodes[a].s)/(nodes[b].s - nodes[a].s);
    const mix = (list, i) => list[a][i] + (list[b][i] - list[a][i])*t;
    const x = mix(pts, 0), z = mix(pts, 1), nx = mix(normals, 0), nz = mix(normals, 1);
    return { s, x, z, d: along(s), pt: (u, y) => [x + nx*u, y, z + nz*u] };
  };
  // 在路口边缘、两路口中点打断插值，使标线在穿过路口时自动停止。
  const spans = nodes.map((n) => n.s);
  junctions.forEach((c, i) => {
    const next = junctions[i+1];
    if (c.s > c.cut) spans.push(c.s - c.cut);
    if (c.s + c.cut < end) spans.push(c.s + c.cut);
    if (next) spans.push((c.s + c.cut + next.s - next.cut)/2);
  });
  const sections = spans.sort((a,b) => a-b).map(at);
  const lanes = w >= 28 ? 3 : 2, island = w>40 ? 6.1 : w >= 30 ? 1.55 : .85, lane = w >= 30 ? 3.62 : 3.38;
  const edge = island + lanes*lane;
  // 两侧路灯错开，按全程里程布灯，不在每段接缝重新排队。
  const lights = [];
  for (let s = 17, side = 1; s < end; s += 19, side *= -1) {
    const p = at(s);
    if (p.d > 5) lights.push({ lamp: p.pt(side*(edge - 1.2), 9.2), base: p.pt(side*(edge + .65), .19) });
  }
  return { pts, w, loop, at, end, sections, lanes, lane, edge, island, lights };
}

export function buildStreets(roads, marks, low, traffic=1) {
  const g = new GB(low ? 65536 : 131072), R = rng(1177);
  const reach = low ? 740 : 1450, up = [0, 1, 0];
  for (const { sections, w, loop, edge, island, lights, end, at } of roads) {
    if(w===46) viaduct(g,at,end,traffic);
    const y = loop ? .04 : .08;
    for (let i = 1; i < sections.length; i++) {
      const a = sections[i-1], b = sections[i];
      if (b.s - a.s < .001) continue;
      const h = w/2, start = g.vc;
      g.quad(a.pt(-h, y), a.pt(h, y), b.pt(h, y), b.pt(-h, y), up,
        MAT.ROAD, 0, marks*.5, [-h, h, h, -h], w);
      for (let j = start; j < g.vc; j++) g.U[2*j+1] = Math.round(10*(j < start+2 ? a.d : b.d));
      if (a.d + b.d <= 0 || Math.hypot(a.x, a.z) > reach) continue;
      const strip = (x0, x1, top, id) => g.quad(a.pt(x0, top), a.pt(x1, top), b.pt(x1, top), b.pt(x0, top), up, id, 0);
      strip(-island, island, y + .24, MAT.PAVE);
      for (const side of [-1, 1]) {
        strip(side*edge, side*h, y + .16, MAT.WALK);
        for (const x of [side*island, side*edge]) {
          const curb = x === side*island ? y + .24 : y + .16;
          g.quad(a.pt(x, y), b.pt(x, y), b.pt(x, curb), a.pt(x, curb), null, MAT.CURB, 0);
        }
      }
    }
    // 近处沿街灯有实际的立柱、挑臂和灯头，光源点与挑臂末端共址。
    for (const { lamp: [x, y, z], base: [u, , v] } of lights) {
      if (Math.hypot(x,z) > reach) continue;
      const dx = (x - u)*.07, dz = (z - v)*.07;
      g.quad([u-dx,.1,v-dz], [u+dx,.1,v+dz], [u+dx,y,v+dz], [u-dx,y,v-dz], null, MAT.CURB, 0);
      g.quad([u-dz,.1,v+dx], [u+dz,.1,v-dx], [u+dz,y,v-dx], [u-dz,y,v+dx], null, MAT.CURB, 0);
      g.quad([u,y-.25,v], [x,y,z], [x,y+.23,z], [u,y,v], null, MAT.CURB, 0);
    }
    // 街树只在够宽的人行道，路口让空。高处按真实树冠的占地和疏密读出道路边界。
    for (let s = 8; s < end; s += 9 + R()*5) {
      const p = at(s);
      if (p.d < 9 || Math.hypot(p.x, p.z) > reach) continue;
      for (const side of [-1, 1]) {
        if (R() < .24) continue;
        const [x,,z] = p.pt(side*(edge + w*.095), 0), r = 1.45 + R()*1.45, h = 3.6 + R()*1.5;
        const crown = [x + r*(R()-.5)*.6, h + r*.8, z + r*(R()-.5)*.6];
        const stem = [x, h - 1.3, z];
        g.quad([x-.15,.2,z], [x+.15,.2,z], [x+.1,h,z], [x-.1,h,z], null, MAT.WALK, 0, .35, null, 1);
        g.quad([x,.2,z-.15], [x,.2,z+.15], [x,h,z+.1], [x,h,z-.1], null, MAT.WALK, 0, .35, null, 1);
        let a = [x+r, h, z];
        for (let j = 1; j <= 6; j++) {
          const u = j*TAU/6;
          const radius = j===6 ? r : r*(.84 + R()*.29);
          const b = [x + Math.cos(u)*radius, h + (j===6 ? 0 : R()*.65), z + Math.sin(u)*radius];
          g.tri(a, b, crown, up, MAT.WALK, 0, .5 + R()*.5, 1);
          g.tri(a, b, stem, null, MAT.WALK, 0, .36, 1);
          a = b;
        }
      }
    }
  }
  return g;
}

// 主街中央的双线高架，线路沿道路的实际里程弯曲。桥墩避开平交路口。
// style=47 表示轨道，aUV.y 是连续里程，桥面、列车窗和桥墩随街道一起退场。
function viaduct(g,at,end,traffic) {
  const startVertex=g.vc;
  const deck=16, span=32, half=5.3;
  const sections=[];
  for(let s=26;s<Math.min(end,3150);s+=8) sections.push(at(s));
  for(let i=1;i<sections.length;i++) {
    const a=sections[i-1], b=sections[i];
    const beam=(x,y,u,v,shade,kind=47)=>{
      const start=g.vc;
      g.quad(a.pt(x,y),a.pt(u,v),b.pt(u,v),b.pt(x,y),null,MAT.ROAD,0,shade,[x,u,u,x],kind);
      for(let k=start;k<g.vc;k++) g.U[2*k+1]=Math.round(10*(k<start+2?a.s:b.s));
    };
    beam(-half,deck,half,deck,1);
    for(const dir of [-1,1]) {
      const x=dir*half;
      if (traffic>0) {
        const left=dir*.97, right=dir*4.03;
        beam(left,16.45,left,19.6,.63,48);
        beam(right,16.45,right,19.6,.63,48);
        beam(left,19.6,right,19.6,1,48);
      }
      beam(x,deck,x,deck+1,.65);
      beam(x,deck,x*.69,deck-2.1,.31);
      beam(x*.69,deck-2.1,0,deck-2.1,.18);
      for(const offset of [1.78,3.23]) {
        const r=dir*offset;
        beam(r-.11,deck+.16,r+.11,deck+.16,.82);
      }
    }
    if(a.d>=4 && i%(span/8)===1) {
      g.box(a.x,0,a.z,2.05,deck-2,2.05,MAT.CURB,1);
      g.box(a.x,deck-3.7,a.z,3.8,1.6,3.8,MAT.CURB,1);
    }
  }
  // 广场边的终点站。两侧用成排立柱托住悬挑站棚。
  for(let i=1;i<14;i++) {
    const a=sections[i-1], b=sections[i];
    for(const sign of [-1,1]) {
      const e=sign*5.65, x=sign*9.4;
      for (const h of [16.7,22.3]) {
        g.quad(a.pt(e,h),a.pt(x,h),b.pt(x,h),b.pt(e,h),null,MAT.CURB,1);
        g.quad(a.pt(x,h),a.pt(x,h-.62),b.pt(x,h-.62),b.pt(x,h),null,MAT.CURB,1);
      }
      const [u,,v]=a.pt(sign*7.3,0);
      g.box(u,16.7,v,.58,5.6,.58,MAT.CURB,1);
      const [px,,pz]=a.pt(sign*5.24,0);
      g.box(px,0,pz,.92,16.7,.92,MAT.CURB,1);
    }
  }
  // 包含桥墩和站台。扫描时整条线一起消隐，地面道路仍可见。
  for(let k=startVertex;k<g.vc;k++) if(g.A[4*k+2]===MAT.CURB) g.A[4*k+3]=49;
}
