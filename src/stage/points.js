// 每粒数据只有一次出生、一个落点。先按整栋楼的径向距离分批，再在批内
// 按方位角配到人物与椅子的一层。整片立面会一起抬起，折入同一束，最后散到壳上。
import * as THREE from 'three';
import { GLSL_NOISE, GLSL_WORLD } from './citymat.js';
import { sampleSurface } from './figure.js';

import { GLSL_FLIGHT } from './contours.js';
const BANDS = 72;

export function buildPoints({ city, fig, K, ry, origin, pixelRatio, rnd }) {
  const { count: n, pos: src, seed } = city.points;
  const { P, N } = sampleSurface(fig, n, rnd);
  const dst = new Float32Array(n * 3), cs = Math.cos(ry), sn = Math.sin(ry);
  const radius = new Float32Array(n), height = new Float32Array(n);
  const azimuth = new Float32Array(n), targetAngle = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const j = i*3, b = city.routes.get(seed[i]);
    const x = P[j]*K + N[j]*0.65, z = P[j+2]*K + N[j+2]*0.65;
    dst[j] = origin.x + x*cs + z*sn; dst[j+2] = origin.z - x*sn + z*cs;
    height[i] = dst[j+1] = P[j+1]*K + N[j+1]*0.65;
    radius[i] = b.rank; azimuth[i] = b.angle;
    targetAngle[i] = Math.atan2(dst[j+2] - origin.z, dst[j] - origin.x);
  }
  // 先固定每一层的点数。任何高度的落点都在下一层之前抵达，实体才可以跟着生长。
  const order = key => Uint32Array.from({ length: n }, (_, i) => i).sort((a, b) => key[a] - key[b]);
  const from = order(radius), to = order(height);
  const landing = new Float32Array(n*3), route = new Float32Array(n*4);
  for (let s = 0; s < BANDS; s++) {
    const a = Math.floor(s*n/BANDS), b = Math.floor((s+1)*n/BANDS);
    from.subarray(a,b).sort((i,j) => azimuth[i] - azimuth[j]);
    to.subarray(a,b).sort((i,j) => targetAngle[i] - targetAngle[j]);
    for (let k = a; k < b; k++) {
      const i = from[k], j = to[k];
      for (let d = 0; d < 3; d++) landing[3*i+d] = dst[3*j+d];
      route[4*i] = seed[i];
      route[4*i+1] = radius[i];
      route[4*i+2] = azimuth[i];
      route[4*i+3] = rnd();
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(src, 3));
  geo.setAttribute('aDst', new THREE.BufferAttribute(landing, 3));
  geo.setAttribute('aR', new THREE.BufferAttribute(route, 4));
  const U = { ...city.uniforms, uAlpha: { value: 1 }, uSizeK: { value: 1 },
    uEnergy: { value: 1 } };
  const mat = new THREE.ShaderMaterial({
    uniforms: U, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      attribute vec3 aDst; attribute vec4 aR;
      uniform float uAlpha, uPx, uSizeK, uEnergy;
      varying vec3 vC;
      ${GLSL_NOISE}
      ${GLSL_WORLD}
      ${GLSL_FLIGHT}
      void main(){
        float s = stageAt(position,aR.x);
        float born = smoothstep(2.46,3.5,s);
        float p = travelAt(aR.y);
        float lift = smoothstep(0.,.46,p)*(1.-smoothstep(.51,1.,p));
        vec3 pos = fly(position, aDst, p, aR.z, position.y);
        vec4 mv = viewMatrix*vec4(pos,1.);
        float hot = smoothstep(.955,.995,aR.w);
        float d = max(-mv.z,1.);
        gl_PointSize = clamp((1.2 + .8*hot + .35*lift)*uSizeK*1600./d,1.12,2.4)*uPx;
        // 亮度随城市的投影密度、收束程度、是否已落位而变。减轻近景中的白色团块。
        float fog = exp(-d*.00048);
        float landed = smoothstep(.77,1.,p);
        float energy = mix(.95, .3, lift)*(1. - .6*landed)*(.4 + hot*1.9 + .55*aR.w);
        // 一种颜色：白绿。少数「热」的点偏白，其余是翠色（负责人不要按窗灯上色的彩色点）
        vec3 col = mix(JADE, vec3(.9,1.,.96), hot*.7 + .25*aR.w);
        vC = col*energy*born*uEnergy*fog*uAlpha;
        gl_Position = projectionMatrix*mv;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vC;
      void main(){
        vec2 uv = gl_PointCoord - .5;
        float f = max(0.,1.-4.*dot(uv,uv));
        gl_FragColor = vec4(vC*f*f,1.);
      }`,
  });
  const points = new THREE.Points(geo, mat); points.frustumCulled = false; points.renderOrder = 4;
  return { points, uniforms: U, count: n };
}
