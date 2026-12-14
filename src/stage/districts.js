// 以出城方向为纵轴，横轴的正方向在主镜头左侧。所有位置、间距和高度均为米。
export const avenueAngle = Math.atan2(-3,4);
export const avenueBend = r => -.115*Math.sin((r-235)/365);
const axis = (x,z) => [.8*x-.6*z,.6*x+.8*z];
const bell = t => Math.exp(-t*t);

// 纵、横、纵深、宽、高。中心留出广场，两翼的办公组团前后错开。
// 第二道天际线在低矮居住带后面，远处两档画质都有实际建筑遮挡。
const districts = [
  [-140,155,290,190,195], [-20,-200,265,145,170],
  [310,310,145,175,126], [440,-320,210,145,155],
  [835,210,140,112,144], [910,-228,148,95,158],
  [-920,-640,320,194,208], [-1460,360,240,260,185],
  [-720,820,310,190,148], [-1800,-1240,330,290,170],
  [320,1470,390,220,171], [700,-1450,300,340,143],
  [1800,250,245,320,148], [-2650,80,380,500,148],
];

export function envelope(x,z,dome=1) {
  const [u,v] = axis(x,z);
  const base = 27 + 13*Math.cos((u+v)/163)*Math.cos(v/98) + 18*bell(v/1600);
  let ridge = 0;
  for (const [a,b,l,w,h] of districts) {
    const mass = h*bell((u-a)/l)*bell((v-b)/w);
    ridge = Math.max(ridge,mass*(Math.abs(a)<400 && Math.abs(b)<400 ? dome : 1));
  }
  // 远侧老城区与前景大街之间留出渐宽的开口，近处相机能看见塔基。
  if (u>75 && u<1450) {
    const curb = Math.abs(v-u*avenueBend(u));
    const clearance = Math.max(0,Math.min(1,(curb-46)/100));
    return Math.min(base+ridge,24+.038*u+230*clearance*clearance);
  }
  return base+ridge;
}

// 从符合净宽的真实地块中择址，保留街道、灯光图、扫描和剖线的单一数据源。
const spires = [
  [-135,157,289,'fold'], [-240,238,238,'taper'], [-60,-191,286,'atrium'],
  [276,296,213,'tube'], [470,-348,212,'terrace'],
  [815,212,250,'exchange'], [914,-224,254,'fold'],
  [-964,-636,278,'blade'], [-1470,375,267,'fold'], [-735,814,247,'terrace'],
];
export function placeLandmarks(jobs,limit,dome) {
  const chosen = [];
  for (const [a,b,h,type] of spires) {
    let best, score = 150;
    for (const j of jobs) {
      if (j.hero || j.minor || Math.min(j.w,j.d)<29 || Math.max(j.w,j.d)<40) continue;
      const [u,v] = axis(j.x,j.z);
      if (u>60 && Math.abs(v)<135) continue;
      const cost = Math.hypot(u-a,v-b) - Math.min(j.w,j.d)*.34;
      if (cost>=score || chosen.some(c=>Math.hypot(j.x-c.x,j.z-c.z)<95)) continue;
      score=cost; best=j;
    }
    if (!best) continue;
    const height = Math.min(limit,h*(Math.abs(a)<250 ? dome : 1));
    if (height<90) continue;
    best.h=height;
    best.type=type;
    if (best.w<best.d) {
      [best.w,best.d]=[best.d,best.w];
      best.ang+=Math.PI/2;
    }
    chosen.push(best);
  }
  return chosen;
}

// 扫描镜头左后方的两片街区。用地块内的定位点找边界，不依赖街区遍历顺序。
const infillSites = [
  { x:-626, z:874, width:72, depth:46, height:74 },
  { x:-491, z:2298, width:99, depth:59, height:46 },
];

export function fillScanDistrict({inside,cx,cz,ang},blocks,jobs,limit,random) {
  const site = infillSites.find(p=>inside(p.x,p.z,0));
  if (!site) return false;
  const c=Math.cos(ang), s=Math.sin(ang);
  const {width,depth,height}=site;
  const at=(u,v)=>[cx+u*c-v*s,cz+u*s+v*c];
  const offsets=[[-1,-1],[1,-1],[1,1],[-1,1],[0,0]];
  function plot(u,v,w,d,split) {
    if (!offsets.every(([a,b])=>inside(...at(u+a*w/2,v+b*d/2),3))) {
      // 弧形道路旁只保留能退足路宽的小地块。
      if (split) for(const a of [-1,1]) for(const b of [-1,1])
        plot(u+a*w/4,v+b*d/4,w/2-3,d/2-3,false);
      return;
    }
    const [x,z]=at(u,v), r=Math.hypot(x,z);
    blocks.push({x,z,w,d,r,ang,st:split?7:3});
    const rise=Math.exp(-((u/155)**2+(v/230)**2));
    // 较长的街面间隔穿插成对住宅，向主街过渡时逐步降低高度。
    const pair=split && random()<.44;
    const span=pair ? w/2 : w;
    for (const shift of pair ? [-w/4,w/4] : [0]) {
      const [bx,bz]=at(u+shift,v);
      const h=Math.min(limit,(12+height*(.25+.55*rise))*(.65+.56*random())*(split?1:.64));
      const type=h>49 ? (random()<.55?'stepped':'office') : (random()<.48?'midrise':'loft');
      jobs.push({x:bx,z:bz,w:span-3,d:d-3,r:Math.hypot(bx,bz),ang,h,type,minor:!split,id:jobs.length+1});
    }
  }
  for(let i=-6;i<=6;i++) for(let j=-10;j<=10;j++)
    plot(i*(width+14),j*(depth+13),width,depth,true);
  return true;
}
