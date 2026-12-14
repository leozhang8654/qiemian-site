// 出窗到扫描开始的镜头。规划阶段和实际运镜引用同一组坐标，单位为米。
export const CITY_TRACK = [
  [.158, [5,404.4,-26], [0,400.8,0], 34],
  [.182, [51,410,-95], [-6,392,0], 34],
  [.2, [120,405,-190], [0,360,0], 34],
  [.215, [278,321,-268], [-15,307,-35], 36],
  [.232, [486,224,-361], [-22,245,-51], 36],
  [.245, [690,189,-495], [-39,212,-55], 34],
  [.255, [867,198,-636], [-50,185,-73], 30],
  [.27, [1000,194,-682], [-70,175,-92], 28],
  [.325, [1190,205,-856], [-81,163,-104], 25],
  [.37, [1300,255,-1010], [-77,152,-98], 23.5],
];

// 沿轨迹每约 60 m 取一次景。用屋顶和上层的投影尺寸定优先级，
// 预先做好可见面，滚动中不切模型，扫描和重构也一直用原来的几何。
// 主动调高建筑限高时，低空掠过屋顶的数个机位随屋面抬高。
export function cityTrack(hmax = 290) {
  const rise = Math.min(104, Math.max(0, hmax - 290));
  if (!rise) return CITY_TRACK;
  return CITY_TRACK.map(([t,[x,y,z],look,fov]) =>
    [t,[x,y+rise*Math.max(0,Math.min(1,(t-.20)/.032)),z],look,fov]);
}

function sampleTrack(custom,hmax) {
  const keys = cityTrack(hmax).slice();
  for (const key of custom) {
    if (key[0] < .13 || key[0] > .44) continue;
    const old = keys.findIndex(k => Math.abs(k[0]-key[0]) < .006);
    if (old === -1) keys.push(key); else keys[old] = key;
  }
  keys.sort((a,b) => a[0]-b[0]);
  const poses = [];
  for (let i = 1; i < keys.length; i++) {
    const [,p,a,f=35] = keys[i-1], [,q,b,g=35] = keys[i];
    const steps = Math.max(2,Math.ceil(Math.hypot(p[0]-q[0],p[1]-q[1],p[2]-q[2])/60));
    for (let s = 0; s <= steps; s++) {
      const t = s/steps, mix = (u,v) => u + t*(v-u);
      const [x,y,z] = p.map((c,k) => mix(c,q[k]));
      const dx = mix(a[0],b[0])-x, dz = mix(a[2],b[2])-z;
      const d = Math.hypot(dx,dz) || .001;
      poses.push({x,y,z, ux:dx/d, uz:dz/d, slope:(mix(a[1],b[1])-y)/d, tan:Math.tan(mix(f,g)*Math.PI/360)});
    }
  }
  return poses;
}

export function assignDetail(jobs, low, gen) {
  const poses = sampleTrack(gen.cams || [],gen.hmax);
  const detail = gen.nearDetail ?? 1;
  for (const j of jobs) {
    const radius = Math.hypot(j.w,j.d)*.5;
    let px = 0;
    for (const p of poses) {
      const x = j.x-p.x, z = j.z-p.z, along = x*p.ux+z*p.uz;
      if (along < -radius || Math.abs(z*p.ux-x*p.uz) > along*p.tan*2.35+radius) continue;
      const y = p.y+p.slope*along, extent = p.tan*along*1.25+radius;
      if (y-extent > j.h || y+extent < 0) continue;
      const distance = Math.hypot(Math.max(0,Math.hypot(x,z)-radius),Math.max(0,p.y-j.h));
      px = Math.max(px,540/(p.tan*Math.max(1,distance)));
    }
    j.score = px*(.7+.3*Math.min(1,j.h/105));
    j.lod = j.r < (low ? 800 : 1200) || px > (low ? 2 : 1.32) ? 1 : 2;
  }
  const visible = jobs.filter(j => !j.minor && j.score > 1.85).sort((a,b) => b.score-a.score);
  visible.slice(0,Math.round((low ? 28 : 108)*detail)).forEach(j => { j.lod = 0; });
  for (const j of jobs) if (j.hero || j.r < (low ? 205 : 315)) j.lod = 0;
}
