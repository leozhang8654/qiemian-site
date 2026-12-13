// 点云：城市的最后一个状态，也是人的第一个状态。
// 每个点生在一栋楼的立面上（扫描波把那里变成点的时候它才出现），之后沿着自己的方位角向中心收拢、升起，
// 落到那个坐着的人（和椅子）表面上的一个位置。源和目的地按方位角配对（同一个方向来的点落在人朝那个方向的一面），
// 每个方向里离得近的点落在低处：所以人是从椅子和脚开始，自下而上长出来的。
import * as THREE from 'three';
import { GLSL_NOISE, GLSL_WORLD } from './citymat.js';
import { sampleSurface } from './figure.js';

export function buildPoints({ city, fig, K, ry, origin, pixelRatio, rnd }) {
  const n = city.points.count, src = city.points.pos, seed = city.points.seed;
  const { P: tl, N: tn } = sampleSurface(fig, n, rnd);
  // 目的地换到世界坐标，并沿法线往外推一点（悬在表面上，不和实体的面打架）
  const dst = new Float32Array(n * 3), cs = Math.cos(ry), sn = Math.sin(ry), out = 2.2;
  for (let i = 0; i < n; i++) {
    const x = tl[i * 3] * K + tn[i * 3] * out, y = tl[i * 3 + 1] * K + tn[i * 3 + 1] * out, z = tl[i * 3 + 2] * K + tn[i * 3 + 2] * out;
    dst[i * 3] = origin.x + x * cs + z * sn; dst[i * 3 + 1] = y; dst[i * 3 + 2] = origin.z - x * sn + z * cs;
  }
  // 配对
  const thS = new Float32Array(n), rS = new Float32Array(n), thT = new Float32Array(n), hT = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const ax = src[i * 3] - origin.x, az = src[i * 3 + 2] - origin.z; thS[i] = Math.atan2(az, ax); rS[i] = Math.hypot(ax, az);
    const bx = dst[i * 3] - origin.x, bz = dst[i * 3 + 2] - origin.z; thT[i] = Math.atan2(bz, bx); hT[i] = dst[i * 3 + 1];
  }
  const order = (key) => { const o = new Uint32Array(n); for (let i = 0; i < n; i++) o[i] = i; return o.sort((a, b) => key[a] - key[b]); };
  const oS = order(thS), oT = order(thT);
  const aDst = new Float32Array(n * 3), aR = new Float32Array(n * 4);
  const sectors = 96, per = Math.ceil(n / sectors);
  for (let s = 0; s < sectors; s++) {
    const a = s * per, b = Math.min(n, a + per); if (a >= b) break;
    const ss = oS.subarray(a, b).slice().sort((p, q) => rS[p] - rS[q]), tt = oT.subarray(a, b).slice().sort((p, q) => hT[p] - hT[q]);
    for (let k = 0; k < ss.length; k++) {
      const i = ss[k], j = tt[k];
      aDst[i * 3] = dst[j * 3]; aDst[i * 3 + 1] = dst[j * 3 + 1]; aDst[i * 3 + 2] = dst[j * 3 + 2];
      aR[i * 4] = seed[i]; aR[i * 4 + 1] = k / Math.max(1, ss.length - 1); aR[i * 4 + 2] = rnd(); aR[i * 4 + 3] = rnd();
    }
  }
  // 人长到多高了：到达的先后就是高度的先后
  const heights = Float32Array.from(hT).sort();
  const heightAt = (q) => heights[Math.min(n - 1, Math.max(0, Math.round(q * (n - 1))))];

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(src, 3));
  geo.setAttribute('aDst', new THREE.BufferAttribute(aDst, 3));
  geo.setAttribute('aR', new THREE.BufferAttribute(aR, 4));
  const U = { ...city.uniforms, uMorph: { value: 0 }, uAlpha: { value: 1 }, uGhost: { value: 1 }, uPx: { value: pixelRatio }, uSizeK: { value: 1 } };
  const mat = new THREE.ShaderMaterial({
    uniforms: U, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      attribute vec3 aDst; attribute vec4 aR; uniform float uMorph, uAlpha, uGhost, uPx, uSizeK; varying vec3 vC; varying float vA;
      ${GLSL_NOISE}
      ${GLSL_WORLD}
      void main(){
        vec3 src = position;
        float s = stageAt(src, aR.x), born = smoothstep(2.9, 3.9, s);
        // 数据状态：点慢慢对齐到一个 6 米的格子上，像被整理过
        float q = smoothstep(4.1, 5., s);
        src = mix(src, (floor(src/6.) + .5)*6., q*.8);
        src.y += sin(uTime*.5 + aR.z*40.)*1.4*q;
        // 重组
        // 每十六个点里有一个留在原地：人坐起来以后，平原上还剩一层很淡的城市的影子
        float stay = step(.9375, fract(aR.z*13.7 + aR.w*5.3));
        float p = clamp((uMorph - aR.y*.5)/.5, 0., 1.)*(1. - stay), e = p*p*p*(p*(p*6. - 15.) + 10.);
        vec2 a = src.xz - uOrigin, b = aDst.xz - uOrigin;
        float ra = length(a), rb = length(b), tha = atan(a.y, a.x), dth = atan(b.y, b.x) - tha;
        dth -= 6.2831853*floor(dth/6.2831853 + .5);
        float arc = sin(p*3.14159265);
        float r = mix(ra, rb, e), th = tha + dth*e + arc*.22*(aR.z - .3);
        float y = mix(src.y, aDst.y, e) + arc*(70. + ra*.13)*(.55 + .9*aR.w);
        vec3 pos = vec3(uOrigin.x + cos(th)*r, y, uOrigin.y + sin(th)*r);
        // 到了以后在原地极轻地呼吸
        pos += (vec3(h11(aR.z*7.), h11(aR.w*13.), h11(aR.z*29.)) - .5)*1.6*step(1., p)*sin(uTime*.7 + aR.w*30.);
        vec4 mv = viewMatrix*vec4(pos, 1.); float d = -mv.z;
        // 少数点更大更亮（约八分之一），其余的很暗：远看是一层细尘上零星的亮点，不是一片均匀的灰
        float hot = step(.875, fract(aR.w*7.31 + aR.z*3.7));
        float sz = (1.1 + .5*aR.w + 1.1*hot + 1.4*arc)*uSizeK;
        gl_PointSize = clamp(sz*uPx*700./d, 1.3*uPx, 2.7*uPx);
        // 颜色：在城市里带着窗灯的冷暖；成为人之后是淡淡的玉色
        vec3 cCity = aR.z < .58 ? vec3(.62,.9,.8) : aR.z < .8 ? vec3(1.,.74,.44) : vec3(.82,.92,1.);
        vC = mix(cCity, mix(vec3(.62,1.,.86), vec3(1.,.93,.8), step(.93, aR.z)), e);
        vA = born*mix(uAlpha, uGhost, stay)*mix(.36 + 1.3*hot, .5 + .9*hot, e)*(1. + .5*arc);
        gl_Position = projectionMatrix*mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uVis; varying vec3 vC; varying float vA;
      void main(){ float d = length(gl_PointCoord - .5)*2.; if (d > 1. || vA < .003) discard; float f = 1. - d; gl_FragColor = vec4(vC*f*(.6 + .4*f)*vA, 1.); }`,
  });
  const points = new THREE.Points(geo, mat); points.frustumCulled = false; points.renderOrder = 4;
  return { points, uniforms: U, heightAt, count: n };
}
