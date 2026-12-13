// 后期：泛光 → 色调映射 → 调色（暗部偏青绿、亮部偏暖、轻微暗角、胶片颗粒、边缘极轻的色散）
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

export function makePost(renderer, scene, camera, { samples = 4, bloom = true } = {}) {
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  const target = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples });
  const composer = new EffectComposer(renderer, target);
  composer.addPass(new RenderPass(scene, camera));
  const bloomPass = new UnrealBloomPass(new THREE.Vector2(size.x / 2, size.y / 2), 0.5, 0.62, 0.82);
  bloomPass.enabled = bloom; composer.addPass(bloomPass);
  composer.addPass(new OutputPass());
  const grade = new ShaderPass({
    uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uGrain: { value: 0.02 }, uVig: { value: 0.55 }, uTint: { value: 1 }, uCA: { value: 0.0003 }, uFade: { value: 1 } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position, 1.); }',
    fragmentShader: /* glsl */ `
      uniform sampler2D tDiffuse; uniform float uTime, uGrain, uVig, uTint, uCA, uFade; varying vec2 vUv;
      float hh(vec2 p){ vec3 q = fract(vec3(p.xyx)*.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y)*q.z); }
      void main(){
        vec2 cc = vUv - .5; float r2 = dot(cc, cc);
        vec3 c = vec3(texture2D(tDiffuse, vUv + cc*uCA*r2*4.).r, texture2D(tDiffuse, vUv).g, texture2D(tDiffuse, vUv - cc*uCA*r2*4.).b);
        float l = dot(c, vec3(.299,.587,.114));
        c = mix(c, c*vec3(.84,1.05,.99) + vec3(0.,.006,.004), (1. - smoothstep(0., .42, l))*uTint);
        c = mix(c, c*vec3(1.045,1.,.93), smoothstep(.5, 1., l)*uTint);
        c = mix(c, c*c*(3. - 2.*c), .16);
        c *= mix(1., smoothstep(1.02, .28, sqrt(r2)*1.22), uVig);
        c += (hh(gl_FragCoord.xy + fract(uTime)*91.7) - .5)*uGrain*(1. - .5*l);
        gl_FragColor = vec4(c*uFade, 1.);
      }`,
  });
  composer.addPass(grade);
  return { composer, bloom: bloomPass, grade, setSize(w, h) { composer.setSize(w, h); }, setPixelRatio(r) { composer.setPixelRatio(r); } };
}
