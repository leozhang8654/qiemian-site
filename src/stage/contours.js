// 一条楼板边换一条等高线。两端都在同一个三角形内，不跨空隙连接手臂、躯干或椅架。
import * as THREE from 'three';

export const FLIGHT = .37;

// 三角形与平行的水平面相交。边包含下端，不包含上端，水平边不会重复计数。
function sectionLines(geo, K, pitch) {
  const p = geo.attributes.position.array, index = geo.index.array;
  const layers = [];
  let count = 0, length = 0;
  const scale = K / pitch;
  for (let i = 0; i < index.length; i += 3) {
    let a = 3*index[i], b = 3*index[i+1], c = 3*index[i+2];
    if (p[a+1] > p[b+1]) [a,b] = [b,a];
    if (p[b+1] > p[c+1]) [b,c] = [c,b];
    if (p[a+1] > p[b+1]) [a,b] = [b,a];
    for (let k = Math.ceil(p[a+1]*scale - .5); k + .5 < p[c+1]*scale; k++) {
      const y = (k + .5)/scale;
      const d = y < p[b+1] ? a : b, e = d === a ? b : c;
      const u = (y - p[a+1])/(p[c+1] - p[a+1]), v = (y - p[d+1])/(p[e+1] - p[d+1]);
      const x = p[a] + (p[c] - p[a])*u, z = p[a+2] + (p[c+2] - p[a+2])*u;
      const X = p[d] + (p[e] - p[d])*v, Z = p[d+2] + (p[e+2] - p[d+2])*v;
      const len = Math.hypot(X-x,Z-z);
      if (!(len > 1e-7)) continue;
      count++; length += len;
      (layers[k] ??= []).push(x,z,X,Z,len);
    }
  }
  return { layers, count, length };
}

export function bindContours(city, fig, K, ry, origin) {
  const n = city.stats().lines;
  let pitch = 4.2, cut = sectionLines(fig.geo, K, pitch);
  // 每个截面至少分到足够的边以保持封闭。低档城市更小，按实际线数决定层距。
  while (cut.count > n) {
    pitch *= 1.05*cut.count/n;
    cut = sectionLines(fig.geo, K, pitch);
  }
  if (!cut.count) throw new Error('无法得到人物截面');
  const cs = Math.cos(ry)*K, sn = Math.sin(ry)*K;
  const dst = new Float32Array(n*6), angle = new Float32Array(n);
  const heights = new Float32Array(n);
  // 同一层的线段按方位角排列。多余的边按弧长分给较长的线段，不丢弃任何城市边。
  let start = 0, distance = 0, split = 0;
  const order = new Uint32Array(n);
  cut.layers.forEach((layer, k) => {
    let i = start;
    for (let j = 0; j < layer.length; j += 5) {
      distance += layer[j+4];
      const next = Math.round(distance/cut.length * (n-cut.count)), parts = 1+next-split;
      split = next;
      const x = layer[j], z = layer[j+1], dx = (layer[j+2]-x)/parts, dz = (layer[j+3]-z)/parts;
      for (let l = 0; l < parts; l++, i++) {
        order[i] = i;
        heights[i] = (k+.5)*pitch;
        for (let end = 0; end < 2; end++) {
          const u = x + dx*(l+end), v = z + dz*(l+end), m = 6*i + 3*end;
          dst[m] = origin.x + cs*u + sn*v; dst[m+1] = heights[i]; dst[m+2] = origin.z - sn*u + cs*v;
        }
        angle[i] = Math.atan2(dst[6*i+2]-origin.z,dst[6*i]-origin.x);
      }
    }
    start = i;
  });
  if (start !== n) throw new Error('截面线段数量不匹配');

  // 楼栋的出发顺序由 city.js 按距家的半径计算。每一批再按方位分配，
  // 让来自同一栋楼的线在起飞时维持原来的形状。
  const rank = new Float32Array(n), azimuth = new Float32Array(n), from = new Uint32Array(n);
  let idx = 0;
  for (const mesh of city.lineMeshes) {
    const a = mesh.geometry.attributes.aB.array;
    for (let j = 0; j < a.length; j += 4, idx++) {
      from[idx] = idx;
      rank[idx] = a[j]; azimuth[idx] = city.routes.get(a[j+1]).angle;
    }
  }
  from.sort((a,b) => rank[a]-rank[b]);
  const match = new Uint32Array(n);
  for (let b = 0; b < 72; b++) {
    const a = Math.floor(n*b/72), end = Math.floor(n*(b+1)/72);
    from.subarray(a,end).sort((i,j) => azimuth[i]-azimuth[j]);
    order.subarray(a,end).sort((i,j) => angle[i]-angle[j]);
    for (let i = a; i < end; i++) match[from[i]] = order[i];
  }
  idx = 0;
  for (const mesh of city.lineMeshes) {
    const geo = mesh.geometry, p = geo.attributes.position.array;
    const target = new Float32Array(p.length), travel = new Float32Array(p.length);
    for (let j = 0; j < p.length; j += 6, idx++) {
      const off = 6*match[idx];
      for (let d = 0; d < 6; d++) target[j+d] = dst[off+d];
      // 同一线段的两端共用轨道，绝不拉出连接两栋楼的长线。
      const vertical = Math.abs(p[j+1]-p[j+4]) > .01;
      for (const a of [j,j+3]) {
        travel[a] = azimuth[idx]; travel[a+1] = vertical ? 1 : 0;
        travel[a+2] = (p[j+1]+p[j+4])*.5;
      }
    }
    geo.setAttribute('aLanding', new THREE.BufferAttribute(target,3));
    geo.setAttribute('aTravel', new THREE.BufferAttribute(travel,3));
  }
  // 实体始终落后于线框前沿，沿高度插值，避免椅面处台阶式跳动。
  const samples = 128, table = new Float32Array(samples+1);
  for (let i = 0; i <= samples; i++) table[i] = heights[Math.round(i*(n-1)/samples)];
  table[0] = fig.boxAll.min.y*K; table[samples] = fig.boxAll.max.y*K + 1;
  return (morph) => {
    const q = THREE.MathUtils.clamp((morph-FLIGHT)/(1-FLIGHT),0,1);
    const t = q*samples, i = Math.min(samples-1, Math.floor(t));
    const h = THREE.MathUtils.lerp(table[i],table[i+1],t-i);
    return h - 23*(1-THREE.MathUtils.smoothstep(q,.91,1));
  };
}

// 同楼的玻璃窗和楼板共用这一段轨迹。先整栋升起，之后折成弧，最后贴合人体和座椅。
export const GLSL_FLIGHT = /* glsl */ `
  uniform float uMorph, uLift, uBend;
  float travelAt(float rank){
    return clamp((uMorph - (1.-${FLIGHT})*rank)/${FLIGHT},0.,1.);
  }
  vec3 fly(vec3 src, vec3 dest, float p, float a, float midY){
    if (p <= 0.) return src;
    if (p >= 1.) return dest;
    float e = smoothstep(.12,.985,p);
    float lift = smoothstep(0.,.48,p)*(1.-smoothstep(.53,1.,p));
    float lane = floor(a*3.8197186+.5)/3.8197186;
    float phi = mix(a,lane,.87) + uBend*(.31+.09*sin(lane*3.))*lift;
    float r = length(src.xz-uOrigin);
    vec2 spine = uOrigin+vec2(cos(phi),sin(phi))*r;
    vec3 pos = mix(src,dest,e);
    float fold = smoothstep(.13,.56,p);
    pos.xz += (spine-src.xz)*(1.-e)*fold;
    float crest = (.8+.2*sin(3.*lane+1.4))*(145.+r*.094)*uLift;
    pos.y += lift*crest - (1.-e)*fold*(src.y - .21*midY);
    return pos;
  }
`;
