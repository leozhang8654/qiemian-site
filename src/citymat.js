// 城市材质：物理材质（混凝土、玻璃、金属、石材、砖）+ 六个崩解阶段
// 阶段 s（每栋楼不同）：0 完整现实 → 1 贴图消失 → 2 材质消失 → 3.5 次级构件和细部消失 → 4.5 只剩底层几何和线框 → 6 数字基底（代码、粒子）
import * as THREE from 'three';

export const GLSL_COMMON = `
uniform float uVirtRate, uVirtP;
float h11(float n){ return fract(sin(n)*43758.5453123); }
float h21(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453123); }
float vn3(vec3 p){ vec3 i=floor(p), f=fract(p); f=f*f*(3.-2.*f); float n=dot(i,vec3(1.,57.,113.));
  return mix(mix(mix(h11(n),h11(n+1.),f.x),mix(h11(n+57.),h11(n+58.),f.x),f.y), mix(mix(h11(n+113.),h11(n+114.),f.x),mix(h11(n+170.),h11(n+171.),f.x),f.y), f.z); }
float bayer2(vec2 a){ a=floor(a); return fract(dot(a, vec2(.5, a.y*.75))); }
float bayer4(vec2 a){ return bayer2(.5*a)*.25 + bayer2(a); }
float stageOf(float P, float bias){ return clamp(P*7. - bias*4.2, 0., 6.); }
// 虚实转换：一条缓慢扫过城市的波带，加上每栋楼各自不定时“虚化”一阵；按楼层逐层翻转
float virtOf(vec3 wp, float seed, float t){
  float sw = sin(dot(wp.xz, vec2(.0031, .0019)) - t*.32 + seed*.6);
  float band = smoothstep(.82, .97, sw);
  float cyc = t*uVirtRate + seed*7.31, ph = fract(cyc);
  float own = step(1. - uVirtP, h11(floor(cyc)*3.7 + seed*13.))*smoothstep(0., .08, ph)*(1. - smoothstep(.36, .45, ph));
  float v = max(band, own);
  return step(h11(floor(wp.y/3.6)*1.3 + seed*41.) * .9 + .05, v);
}
// 大气透视：随距离和高度变化的雾，朝月光方向稍亮
vec3 cityFog(vec3 col, vec3 wp, vec3 cam, vec3 fogC, vec3 sun, float dens){
  vec3 v = wp - cam; float d = length(v);
  float hf = exp(-max(wp.y, 0.)*.0035);
  float f = 1. - exp(-d*dens*(.55 + .45*hf));
  vec3 fc = fogC*(1. + .5*pow(max(dot(v/d, sun), 0.), 6.)) ;
  return mix(col, fc, f);
}`;

export function makeCityMaterials({ atlas, envMap, U }) {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8, metalness: 0, envMap, envMapIntensity: 1, side: THREE.DoubleSide, fog: false });
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec4 aA; attribute vec2 aUV; attribute vec4 aB; uniform float uP, uTime, uClay;
        varying vec4 vA; varying float vU; varying vec4 vB; varying vec3 vWP; varying float vS;
        ${GLSL_COMMON}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vA = aA; vU = aUV.x*.1; vB = aB;
        vS = uClay > .5 ? 0. : stageOf(uP, aB.z);
        // 程序化重构：几何偶尔整段错位一下
        float gl = smoothstep(2.4, 3.2, vS)*(1. - smoothstep(5.6, 6., vS));
        if (gl > 0.) { float band = floor(transformed.y/9. + aB.w*13.); float tk = floor(uTime*.6 + aB.w*7. + band*.37);
          float hh = h11(band*1.7 + tk*3.1 + aB.w*91.); if (hh > .975) transformed.xz += (vec2(h11(hh*13.), h11(hh*29.)) - .5)*5.*gl; }
        vWP = transformed;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float uP, uTime, uClay, uFogD, uVis; uniform vec3 uFogC, uSun; uniform sampler2D uAtlas;
        varying vec4 vA; varying float vU; varying vec4 vB; varying vec3 vWP; varying float vS;
        ${GLSL_COMMON}
        // 立面上的代码流：沿楼面往下流，列与列之间有空隙，密度克制
        float codeFlow(vec2 q, float seed){
          float cs = .85; vec2 g = q/cs, cell = floor(g), f = fract(g); float col = cell.x + floor(seed*997.)*13.;
          if (h11(col*5.31) < .78) return 0.;
          float spd = .5 + h11(col)*1.6, head = (1. - fract(uTime*spd*.035 + h11(col*1.7)))*260. - 40.;
          float dd = q.y - head; if (dd < 0.) return 0.;
          float tr = exp(-dd/(4. + h11(col*3.3)*14.));
          float rate = .15 + h11(cell.y*3.1 + col)*2.;
          float gid = floor(h11(cell.y*1.37 + col*.31 + floor(uTime*rate)*7.7)*256.);
          vec2 g2 = g/16.; vec2 auv = (vec2(mod(gid,16.), 15. - floor(gid/16.)) + f)/16.;
          float gly = textureGrad(uAtlas, auv, dFdx(g2), dFdy(g2)).r;
          float det = 1. - smoothstep(.35, 1.1, fwidth(g.x));
          return mix(.25, gly, det)*tr*(1. + 1.5*step(dd, cs));
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float mId = floor(vA.z*255. + .5), lvl = floor(vA.y*255. + .5), sty = floor(vA.w*255. + .5);
        float s = vS, seed = floor(vB.w*255. + .5)/255., aoV = vA.x; // 插值会带来极小误差，哈希前先取整
        bool ground = mId > 8.5 && mId < 12.5;
        vec3 Ng = normalize(cross(dFdx(vWP), dFdy(vWP)));
        bool vert = abs(Ng.y) < .5;
        float nz = vn3(vWP*.3 + seed*31.);
        // 构件消失用方块式随机（按开间 × 层），读起来像数据被逐格删除，而不是一团团污斑
        float nzb = h21(floor(vert ? vec2(vU*.34, vWP.y*.3) : vWP.xz*.25) + seed*53.);
        // 阶段 4：细部 → 次级构件 → 主要结构，按块状噪声逐步消失
        if (lvl > .5 && s > 2.) { float th = 2. + (3. - lvl)*.5; if (s > th + nzb*.6) discard; }
        // 玻璃幕墙先于实墙消失
        if ((mId == 1. || mId == 13.) && s > 3.2 + nzb*.5) discard;
        float texA = 1. - smoothstep(0., 1., s*1.25 - nz*.35);       // 贴图：表面纹理、污渍、分缝
        float matA = 1. - smoothstep(1., 2., s + (nz - .5)*.5);       // 材质：颜色、反射
        vec3 alb = vec3(.3); float rgh = .85, mtl = 0., em = 0.; vec3 emc = vec3(0.);
        float bay = max(floor(vB.x*255. + .5)*.1, .5), fh = max(floor(vB.y*255. + .5)*.1, 1.);
        vec2 fc = vec2(vU/bay, vWP.y/fh), cell = floor(fc), cf = fract(fc);
        float ch = h21(cell + seed*71.);
        float grime = vn3(vec3(vU*.35, vWP.y*.06, seed*9.))*.6 + vn3(vec3(vU*2.1, vWP.y*.4, seed*5.))*.4;
        float lit = 0.;
        if (mId == 0. || mId == 7.) { alb = vec3(.27,.28,.27)*(mId == 7. ? .82 : 1.); rgh = .9;
          float jn = max(step(.97, fract(vWP.y/1.5)), step(.985, fract(vU/3.))); alb *= 1. - .25*jn*texA; alb *= mix(1., .7 + .5*grime, texA); }
        else if (mId == 4.) { alb = vec3(.36,.35,.32); rgh = .8; alb *= mix(1., .78 + .35*grime, texA); alb *= 1. - .18*step(.95, fract(vWP.y/.9))*texA; }
        else if (mId == 5.) { alb = vec3(.2,.13,.11); rgh = .92; float cw = 1. - smoothstep(.2, .6, fwidth(vWP.y/.075)); alb *= 1. - .3*step(.85, fract(vWP.y/.075))*cw*texA; alb *= mix(1., .75 + .4*grime, texA); }
        else if (mId == 6.) { alb = vec3(.38,.39,.38); rgh = .6; alb *= mix(1., .85 + .25*grime, texA); }
        else if (mId == 2.) { alb = vec3(.16,.17,.17); rgh = .38; mtl = .85; }
        else if (mId == 3.) { alb = vec3(.07,.075,.075); rgh = .55; mtl = .6; alb *= 1. - .35*step(.5, fract(vWP.y/.32))*texA; }
        else if (mId == 15.) { alb = vec3(.42,.43,.41); rgh = .5; mtl = .1; }
        else if (mId == 14.) { alb = vec3(.015); rgh = 1.; }
        else if (mId == 1. || mId == 13.) { // 玻璃：深色反光；按层按间随机亮灯（冷白为主，少量淡绿）
          alb = vec3(.02,.028,.027); rgh = .06 + .08*ch*texA; mtl = mId == 1. ? .92 : .6;
          float spand = mId == 1. ? step(cf.y, .26) : 0.;
          alb = mix(alb, vec3(.05,.06,.058), spand); rgh = mix(rgh, .35, spand);
          lit = step(.82 - .08*h11(seed*13.), ch)*(1. - spand); }
        else if (mId == 8.) { // 远处平面立面：窗户由材质画出
          vec2 wr = sty == 1. ? vec2(.52,.64) : sty == 2. ? vec2(.94,.7) : sty == 3. ? vec2(.62,.55) : sty == 4. ? vec2(1.,.42) : sty == 5. ? vec2(.46,.52) : sty == 6. ? vec2(.8,.76) : sty == 7. ? vec2(.7,.55) : sty == 9. ? vec2(0.) : vec2(.6);
          vec2 fw = fwidth(fc)*1.2;
          vec2 lo = vec2((1. - wr.x)*.5, (1. - wr.y)*.62), hi = lo + wr;
          vec2 inw = smoothstep(lo - fw, lo + fw, cf)*(1. - smoothstep(hi - fw, hi + fw, cf));
          float win = inw.x*inw.y*(1. - smoothstep(.25, .6, max(fw.x, fw.y)));
          float clad = h11(seed*17.);
          vec3 cc = sty == 2. || sty == 6. ? vec3(.12,.13,.13) : sty == 5. ? (clad < .6 ? vec3(.2,.13,.11) : vec3(.34,.33,.3)) : sty == 1. ? vec3(.35,.34,.31) : sty == 7. ? vec3(.36,.37,.36) : vec3(.27,.28,.27);
          if (sty == 9.) cc = vec3(.07)*(1. - .35*step(.5, fract(vWP.y/.32)));
          float avgW = wr.x*wr.y;
          float far = smoothstep(.25, .6, max(fw.x, fw.y));
          alb = mix(cc, vec3(.025,.03,.03), mix(win, avgW*.8, far)); rgh = mix(.85, .15, win); mtl = .5*win*(sty == 2. || sty == 6. ? 1. : .6);
          alb *= mix(1., .8 + .3*grime, texA);
          lit = step(.82 - .08*h11(seed*13.), ch)*mix(win, avgW, far); }
        else if (mId == 9.) { alb = vec3(.035,.037,.037); rgh = .72; alb *= mix(1., .75 + .5*vn3(vWP*.08), texA); }
        else if (mId == 10.) { alb = vec3(.15,.155,.15); rgh = .9; alb *= 1. - .3*max(step(.96, fract(vWP.x/1.5)), step(.96, fract(vWP.z/1.5)))*texA; }
        else if (mId == 11.) { alb = vec3(.22); rgh = .85; }
        else if (mId == 12.) { alb = vec3(.17,.175,.17); rgh = .75; vec2 tq = vWP.xz/1.2; alb *= 1. - .35*max(step(.95, fract(tq.x)), step(.95, fract(tq.y)))*texA; alb *= mix(1., .9 + .2*h21(floor(tq)), texA); }
        // 阶段 2：颜色和反射褪去，变成石墨色素模
        vec3 clay = vec3(.11,.125,.118);
        alb = mix(clay, alb, matA); rgh = mix(.95, rgh, matA); mtl = mix(0., mtl, matA);
        // 室内灯光：低亮度冷白，少量淡绿；材质消失时熄灭
        vec3 lc = mix(vec3(.6,.68,.66), vec3(.3,.55,.42), step(.78, h11(ch*91.)));
        emc += lc*lit*(.07 + .08*h11(ch*37.))*matA;
        // 阶段 4.5：只剩底层几何，外壳变得局部透明
        float tr = smoothstep(3.7, 4.7, s)*.55 + smoothstep(4.7, 5.8, s)*.38;
        float code = 0.;
        // 代码字符暂时关闭（SHOW_CODE），需要时把条件里的 false 改回 true
        if (false && s > 4.4 && vert && !ground) code = codeFlow(vec2(vU, vWP.y), seed)*smoothstep(4.4, 5.4, s);
        float vv = (ground || uClay > .5) ? 0. : virtOf(vWP, seed, uTime);
        tr = max(tr, vv*.88);
        if (!ground && tr > 0. && bayer4(gl_FragCoord.xy) < tr && code < .08) discard;
        alb = mix(alb, vec3(.02,.035,.03), vv); emc *= 1. - vv;
        alb = mix(alb, vec3(.03,.045,.038), smoothstep(3.6, 4.6, s));
        emc += vec3(.12,.85,.35)*code*.25;
        // 地面：后期变成黑色网格（与中央地面接上）
        if (ground) { float gA = smoothstep(3.6, 4.8, s); alb = mix(alb, vec3(.008), gA);
          vec2 p1 = vWP.xz*.25, p3 = vWP.xz/32.; vec2 f1 = fwidth(p1), f3 = fwidth(p3);
          vec2 g1 = abs(fract(p1 - .5) - .5)/max(f1, 1e-4), g3 = abs(fract(p3 - .5) - .5)/max(f3, 1e-4);
          float l1 = (1. - min(min(g1.x, g1.y)/1.4, 1.))*(1. - smoothstep(.15, .5, max(f1.x, f1.y))), l3 = (1. - min(min(g3.x, g3.y)/1.8, 1.));
          emc += gA*vec3(.15,.8,.35)*(l1*.25 + l3*.3); }
        if (uClay > .5 && uClay < 1.5) { alb = vec3(.62); rgh = .9; mtl = 0.; emc = vec3(0.); }
        if (uClay > 1.5 && uClay < 2.5) { alb = vec3(0.); emc = vec3(fh/8., fract(cell.y/7.), gl_FrontFacing ? 1. : 0.); }
        if (uClay > 2.5) { alb = vec3(0.); rgh = 1.; mtl = 0.; emc = vec3(h11(seed*91.), h11(seed*37.), h11(mId*3.1+lvl*7.)); }
        if (!gl_FrontFacing) { alb *= .25; emc *= 0.; }
        diffuseColor.rgb = alb;
        float cR = rgh, cM = mtl, cAO = aoV; vec3 cE = emc;`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = cR;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = cM;')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance = cE;')
      .replace('#include <aomap_fragment>', `float ambientOcclusion = cAO; reflectedLight.indirectDiffuse *= ambientOcclusion; reflectedLight.indirectSpecular *= mix(1., ambientOcclusion, .8); reflectedLight.directDiffuse *= mix(1., ambientOcclusion, .5);`)
      .replace('#include <fog_fragment>', `if (uClay < .5) gl_FragColor.rgb = cityFog(gl_FragColor.rgb, vWP, cameraPosition, uFogC, uSun, uFogD); gl_FragColor.rgb *= uVis;`);
  };
  mat.customProgramCacheKey = () => 'city-v2';

  // 线框：沿体块轮廓和楼层线的微弱绿线（阶段 4 出现）
  const lineMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, uniforms: U,
    vertexShader: `attribute vec2 aB; uniform float uP, uTime, uClay; varying float vS; varying vec3 vWP; varying float vF; varying float vSeed; ${GLSL_COMMON}
      void main(){ vS = uClay > .5 ? 0. : stageOf(uP, aB.x); vWP = position; vSeed = floor(aB.y*255. + .5)/255.; vF = h11(aB.y*91. + floor(uTime*3. + aB.y*7.)); gl_Position = projectionMatrix*viewMatrix*vec4(position,1.); }`,
    fragmentShader: `uniform vec3 uFogC, uSun; uniform float uFogD, uTime, uClay, uVis; varying float vS; varying vec3 vWP; varying float vF; varying float vSeed; ${GLSL_COMMON}
      void main(){ float vv = uClay > .5 ? 0. : virtOf(vWP, vSeed, uTime);
        float a = max(.1 + .34*vv, smoothstep(3.2, 4.3, vS)*(.2 - .08*smoothstep(5.2, 6., vS)))*(.85 + .15*vF)*(uClay > .5 ? 0. : 1.)*uVis;
        float d = length(vWP - cameraPosition); a *= exp(-d*.0018);
        if (a < .01) discard; gl_FragColor = vec4(vec3(.16,.7,.38), a); }`,
  });

  // 从楼面脱离、缓慢上升并消散的数字粒子
  const partMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: U,
    vertexShader: `attribute vec3 aR; uniform float uP, uTime, uPx, uClay; varying float vA; ${GLSL_COMMON}
      void main(){ float s = uClay > .5 ? 0. : stageOf(uP, aR.x); float on = smoothstep(4.3, 5.3, s);
        float ph = fract(uTime*(.018 + .03*aR.z) + aR.y*7.13);
        vec3 p = position + vec3(sin(aR.z*40. + uTime*.3)*ph*3., ph*ph*26., cos(aR.y*30. + uTime*.25)*ph*3.);
        vA = on*sin(ph*3.14159)*.3;
        vec4 mv = viewMatrix*vec4(p,1.); gl_PointSize = clamp((1.2 + aR.z*1.6)*uPx*(160./-mv.z), 1., 4.); gl_Position = projectionMatrix*mv;
        vA *= exp(-(-mv.z)*.0015); }`,
    fragmentShader: `varying float vA; void main(){ float d = length(gl_PointCoord - .5); if (d > .5 || vA < .005) discard; gl_FragColor = vec4(vec3(.25,1.,.5)*.8, vA*(1. - d*2.)); }`,
  });
  return { mat, lineMat, partMat };
}
