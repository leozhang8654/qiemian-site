// 城市材质：夜里的大都市，以及扫描波经过之后的几个状态。
//
// 夜景的原则（负责人 2026-12-12 的两轮整改意见）：
//   · 没有发光的塔冠、光带、光柱、整面发亮的矩形。光只来自三样东西：窗里的房间、街道（路灯和店面）、车。
//   · 立面是分层的：竖向构件和窗下墙有宽度、受光，口沿上有一道细的亮边；玻璃退在里面，映出天和城市自己的灯，
//     每一格玻璃的角度略有不同。所以暗着的楼也看得见结构和材质。
//   · 亮着的窗不是一块平的色块：按视线算出看到的是天花、墙还是地面（室内视差），窗里有进深；有的拉着窗帘、放着百叶。
//     写字楼是某几层里一段一段连着亮，住宅是一户一户亮。亮度压在不过曝的范围里。
//   · 屋顶有设备和机房（几何体），屋面有深浅不一的分块。
//   · 大气只有一层：随高度变稀的雾，按距离把远处推淡、推向地平线的颜色。没有雾面、没有云带。
//
// 每个像素按它离房间的水平距离算出自己所处的阶段 s（扫描波从房间向外走，每 uBand 米一个阶段）：
//   s < 0   实体
//   0       波前：一道光幕扫过（city.js 里的 curtain），表面上留一条细亮线
//   0 … 1   素模：灯一格一格熄掉，材质褪成石墨色的模型
//   1 … 2   蓝图：面涂黑，轮廓线和楼层线亮起来。面还在，所以后面的线被前面的楼挡住（消隐线），读得清
//   2 … 3   结构：面按「开间 × 层」一格格删掉，露出梁柱框架，随后框架也删掉
//   3 … 4   线淡下去，点出现（点云在 points.js）
// 地面不删除：街道的光褪去，换成一张街区轮廓的平面图。
import * as THREE from 'three';

export const GLSL_NOISE = /* glsl */ `
float h11(float n){ return fract(sin(n)*43758.5453123); }
float h21(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453123); }
float vn2(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(h21(i),h21(i+vec2(1.,0.)),f.x), mix(h21(i+vec2(0.,1.)),h21(i+vec2(1.,1.)),f.x), f.y); }
float vn3(vec3 p){ vec3 i=floor(p), f=fract(p); f=f*f*(3.-2.*f); float n=dot(i,vec3(1.,57.,113.));
  return mix(mix(mix(h11(n),h11(n+1.),f.x),mix(h11(n+57.),h11(n+58.),f.x),f.y), mix(mix(h11(n+113.),h11(n+114.),f.x),mix(h11(n+170.),h11(n+171.),f.x),f.y), f.z); }
float bayer2(vec2 a){ a=floor(a); return fract(dot(a, vec2(.5, a.y*.75))); }
float bayer4(vec2 a){ return bayer2(.5*a)*.25 + bayer2(a); }
`;

// 扫描阶段、天空、雾：城市的网格、线框、灯点和天空共用
export const GLSL_WORLD = /* glsl */ `
uniform float uScan, uBand, uRmax, uTime, uVis, uFogD, uFogH, uLights, uLine, uPool, uDome;
uniform vec2 uOrigin;
uniform vec3 uFogC, uSkyZen, uSkyHor, uSkyGlow;
// 城市边缘以外的灯海在波走到城市边缘时一起转化
float stageAt(vec3 wp, float seed){
  return (uScan - min(length(wp.xz - uOrigin), uRmax) - max(wp.y, 0.)*.35 + (seed - .5)*uBand*.3)/uBand;
}
// 夜空：天顶近黑，向地平线平滑地亮起来（城市的光）。只有渐变，没有条带
vec3 skyCol(vec3 d){
  float y = max(d.y, 0.);
  return mix(uSkyHor + uSkyGlow*exp(-y*3.2), uSkyZen, 1. - exp(-y*2.3));
}
// 雾的颜色：俯视时是城市上空的暗霾，越接近地平线越接近天空在地平线上的颜色
vec3 fogCol(vec3 dir){ return mix(uFogC, uSkyHor + uSkyGlow, exp(-abs(dir.y)*5.)); }
// 随高度变稀的雾（沿视线解析积分）。市中心上空的霾被灯照得略暖（uDome）
vec3 applyFog(vec3 col, vec3 wp, vec3 scatter){
  vec3 v = wp - cameraPosition; float d = length(v);
  float y0 = cameraPosition.y, dy = v.y, b = uFogH;
  float t = abs(dy) > .01 ? (exp(-b*y0) - exp(-b*(y0 + dy)))/(b*dy) : exp(-b*y0);
  // 很远的地方完全化进地平线的颜色里：地面和天在地平线上是同一个颜色，没有边
  float f = clamp(1. - exp(-d*uFogD*max(t, 0.) - max(d - 3000., 0.)*.00045), 0., 1.);
  // 霾的颜色随高度变：街谷里被路灯和窗灯照成暖色，屋顶以上是冷的。只在城市上空，出了城就没有
  float low = exp(-max(wp.y, 0.)/120.);
  vec3 warm = vec3(.04,.027,.013)*uDome*low*exp(-length(wp.xz - uOrigin)/1700.);
  return mix(col, fogCol(v/d) + warm + scatter*low, f);
}
`;

export function makeCityMaterials({ U, msaa = true }) {
  const mat = new THREE.ShaderMaterial({
    uniforms: U, side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec4 aA; attribute vec2 aUV; attribute vec4 aB;
      varying vec4 vA; varying float vU; varying vec4 vB; varying vec3 vWP; varying vec3 vN;
      void main(){ vA = aA; vU = aUV.x*.1; vB = aB; vWP = position; vN = normal;
        gl_Position = projectionMatrix*viewMatrix*vec4(position, 1.); }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D uLM; uniform float uLMScale, uWin, uStreet; uniform vec3 uMoon;
      varying vec4 vA; varying float vU; varying vec4 vB; varying vec3 vWP; varying vec3 vN;
      ${GLSL_NOISE}
      ${GLSL_WORLD}
      // 映在玻璃里的东西：天，和城市自己的灯（地平线附近一带稀疏的光点）
      vec3 envRefl(vec3 R){
        vec3 c = R.y > 0. ? skyCol(R) : mix(uFogC, vec3(.05,.042,.03)*uLights, .7);
        vec2 q = vec2(atan(R.z, R.x)*40., R.y*52.), qi = floor(q);
        float pt = step(.84, h21(qi))*smoothstep(.48, .08, length(fract(q) - .5));
        return c + mix(vec3(1.,.7,.4), vec3(.8,.9,1.), step(.6, h21(qi + 5.)))*pt*exp(-abs(R.y + .04)*8.)*.5*uLights;
      }
      // 亮着的房间（室内视差）：p 是窗格里的位置，rd 是视线（x 沿立面、y 向上、z 进屋），dp 是进深
      vec3 room(vec2 p, vec3 rd, float dp, float h){
        rd.z = max(rd.z, .05);
        float tx = (rd.x > 0. ? 1. - p.x : p.x)/max(abs(rd.x), 1e-4), ty = (rd.y > 0. ? 1. - p.y : p.y)/max(abs(rd.y), 1e-4), tz = dp/rd.z;
        float t = min(tx, min(ty, tz)); vec3 q = vec3(p, 0.) + rd*t;
        vec3 c = t == tz ? vec3(.46,.44,.4)*(.6 + .5*h11(h*7.3))*(.72 + .28*step(.5, h21(floor(q.xy*vec2(3., 2.)) + h*31.)))
               : t == ty ? (rd.y > 0. ? vec3(1.2,1.15,1.05) : vec3(.2,.19,.17))
               : vec3(.36,.34,.31);
        return c*(1. - .42*q.z/dp);
      }
      // 每种立面：竖向构件的半宽、窗下墙的高度（都按一格的比例）、墙面的颜色和光泽
      void facadeOf(float sty, float seed, out vec2 fr, out vec3 wallC, out float wallG){
        float c = h11(seed*17.);
        if (sty == 2.) { fr = vec2(.05, .16); wallC = vec3(.05,.055,.06); wallG = .45; }
        else if (sty == 6.) { fr = vec2(.13, .12); wallC = vec3(.045,.048,.052); wallG = .35; }
        else if (sty == 3.) { fr = vec2(.17, .24); wallC = vec3(.12,.122,.124); wallG = .04; }
        else if (sty == 4.) { fr = vec2(0., .46); wallC = c < .5 ? vec3(.13,.13,.128) : vec3(.16,.15,.13); wallG = .04; }
        else if (sty == 5.) { fr = vec2(.28, .44); wallC = c < .55 ? vec3(.11,.066,.052) : vec3(.15,.14,.12); wallG = 0.; }
        else if (sty == 1.) { fr = vec2(.26, .34); wallC = vec3(.16,.148,.126); wallG = 0.; }
        else if (sty == 7.) { fr = vec2(.14, .3); wallC = vec3(.14,.146,.146); wallG = .04; }
        else { fr = vec2(.2, .3); wallC = vec3(.115,.118,.12); wallG = 0.; }
      }
      void main(){
        float mId = floor(vA.z*255. + .5), sty = floor(vA.w*255. + .5);
        float seed = floor(vB.w*255. + .5)/255., aoV = vA.x;
        float bay = max(floor(vB.x*255. + .5)*.1, .5), fh = max(floor(vB.y*255. + .5)*.1, 1.);
        bool ground = mId > 8.5 && mId < 12.5;
        vec3 N = normalize(vN); if (!gl_FrontFacing) N = -N;
        bool vert = abs(N.y) < .5;
        vec3 V = normalize(cameraPosition - vWP);
        float rr = length(vWP.xz - uOrigin);
        float s = stageAt(vWP, ground ? .5 : seed);
        vec3 lm = texture2D(uLM, vWP.xz*uLMScale + .5).rgb;

        // 立面坐标：横向按开间、竖向按层
        vec2 fc = vec2(vU/bay, vWP.y/fh), cell = floor(fc), cf = fract(fc), fw = fwidth(fc);
        float ch = h21(cell + seed*71.), flr = h11(cell.y*7.31 + seed*29.);
        float farF = smoothstep(.5, 1.1, max(fw.x, fw.y));
        float bl = h11(seed*13.7), tk = h11(seed*57.3);
        float office = (sty == 2. || sty == 3. || sty == 4. || sty == 6.) ? 1. : 0.;

        // ---------- 光 ----------
        vec3 amb = mix(vec3(.01,.011,.011), vec3(.024,.034,.044), N.y*.5 + .5);
        vec3 light = amb + vec3(.07,.1,.135)*max(dot(N, uMoon), 0.);
        light += vec3(.022,.019,.014)*exp(-rr/800.)*(1. - .5*abs(N.y))*uLights;        // 市中心的光漫到附近的墙上
        vec3 lampC = mix(vec3(1.,.58,.24), vec3(.82,.88,.96), smoothstep(.56,.74, vn2(vWP.xz*.0013 + 7.)));
        float streetOn = (1. - smoothstep(0., .5, s))*uStreet*uLights;
        if (!ground) { light *= mix(.55, 1., smoothstep(0., 80., vWP.y)); light += lampC*lm.r*streetOn*.55*exp(-max(vWP.y, 0.)/22.); } // 街谷里暗，但被路灯从下面照亮

        // ---------- 材质 ----------
        vec3 alb = vec3(.085), emis = vec3(0.), spec = vec3(0.);
        float grime = .78 + .44*vn3(vec3(vU*.3, vWP.y*.07, seed*9.));
        bool glassQ = mId == 1. || mId == 13., flat8 = mId == 8.;
        if (mId == 0.) alb = vec3(.115,.118,.12)*grime;
        else if (mId == 7.) alb = vec3(.085,.088,.09)*grime;
        else if (mId == 4.) alb = vec3(.16,.148,.126)*grime;
        else if (mId == 5.) alb = vec3(.105,.062,.05)*grime;
        else if (mId == 6.) alb = vec3(.14,.146,.146)*grime;
        else if (mId == 2.) { alb = vec3(.05,.056,.062); spec = envRefl(reflect(-V, N))*(.04 + .96*pow(1. - max(dot(N, V), 0.), 5.))*.5; }
        else if (mId == 3.) alb = vec3(.02,.022,.024);
        else if (mId == 15.) alb = vec3(.1,.105,.1);
        else if (mId == 14.) alb = vec3(.004);
        else if (mId == 9.) alb = vec3(.016,.017,.019);
        else if (mId == 10.) alb = vec3(.05,.05,.048);
        else if (mId == 11.) alb = vec3(.06);
        else if (mId == 12.) alb = vec3(.056,.056,.052);
        // 屋面：深浅不一的分块（设备基座、检修道、天窗）
        if (!vert && !ground) { vec2 rq = vWP.xz*.14, ri = floor(rq); float rh = h21(ri + seed*13.);
          alb = mix(alb, vec3(.17,.175,.175), .65)*(.75 + .5*vn2(vWP.xz*.5)); alb = mix(alb, vec3(.05) + .12*rh, step(.7, rh)*smoothstep(.5, .4, max(abs(fract(rq.x) - .5), abs(fract(rq.y) - .5)))*(1. - smoothstep(.3, .8, fwidth(rq.x)))); }

        vec3 col;
        if ((glassQ || flat8) && vert) {
          // ----- 立面：墙（竖向构件、窗下墙）和退在里面的玻璃 -----
          vec2 fr; vec3 wallC; float wallG; facadeOf(sty, seed, fr, wallC, wallG);
          if (glassQ) { fr = vec2(.035, mId == 1. ? .2 : .02); wallC = vec3(.04,.044,.048); wallG = .4; }  // 近处的楼：墙是真的几何体，这里只剩细竖框
          if (sty == 9.) { fr = vec2(.5, 1.); wallC = vec3(.085,.088,.09)*(1. - .35*step(.5, fract(vWP.y/.32))); }
          vec2 aa = fw*1.1, ex = vec2(min(cf.x, 1. - cf.x) - fr.x, cf.y - fr.y);
          float gx = fr.x > 0. ? smoothstep(-aa.x, aa.x, ex.x) : 1., gy = smoothstep(-aa.y, aa.y, ex.y)*smoothstep(.04 - aa.y, .04 + aa.y, 1. - cf.y);
          // 一格小到接近一个像素时，平滑地退成平均值，免得出摩尔纹
          float win = mix(gx*gy, max(0., (1. - 2.*fr.x)*(.96 - fr.y)), smoothstep(.62, 1.25, max(fw.x, fw.y)));
          // 墙：受光，口沿上一道细亮边
          float lip = (1. - smoothstep(0., aa.x + .012, abs(ex.x)))*gy + (1. - smoothstep(0., aa.y + .012, abs(ex.y)))*gx;
          wallC *= .65 + .85*h11(seed*41.)*h11(seed*41.);  // 有的楼是浅色石材，有的很深
          vec3 wall = wallC*grime*light*mix(1., aoV, .85)*(1. + .9*lip*(1. - farF));
          if (sty == 7.) wall *= .55 + .45*smoothstep(.86, .93, 1. - abs(cf.y - .93));               // 阳台板下面的影子
          wall += envRefl(reflect(-V, N))*(.04 + .96*pow(1. - max(dot(N, V), 0.), 5.))*wallG;
          // 玻璃：每一格的角度略有不同；靠近口沿处压暗（退在里面）
          vec3 T = normalize(vec3(-N.z, 0., N.x));
          if (dot(dFdx(vWP), T)*dFdx(vU) + dot(dFdy(vWP), T)*dFdy(vU) < 0.) T = -T;
          vec3 Ng = normalize(N + T*(ch - .5)*.05 + vec3(0., (h21(cell + 9.) - .5)*.03, 0.));
          float fres = .045 + .955*pow(1. - max(dot(Ng, V), 0.), 5.);
          vec3 tint = tk < .33 ? vec3(.82,1.,.96) : tk < .66 ? vec3(1.,.92,.8) : vec3(.9,.95,1.);
          float reveal = mix(smoothstep(0., .09, min(ex.x + (fr.x > 0. ? 0. : 1.), ex.y)), 1., farF);
          vec3 glass = vec3(.01,.013,.015)*light*8. + envRefl(reflect(-V, Ng))*fres*tint*1.5*(.45 + .55*reveal);
          // 亮着的房间
          float lit, litAvg;
          if (office > .5) { float pA = mix(.08, .42, bl*bl), act = step(1. - pA, flr);
            lit = max(act*smoothstep(.42, .48, vn2(vec2(cell.x*.28 + flr*37., cell.y*.9 + seed*11.))), step(.982, ch)); litAvg = pA*.58 + .018; }
          else { float pR = mix(.12, .4, bl); lit = step(1. - pR, ch); litAvg = pR; }
          vec3 lc = office > .5 ? (tk < .5 ? vec3(1.,.86,.66) : tk < .82 ? vec3(.8,.95,.82) : vec3(.74,.85,1.)) : mix(vec3(1.,.62,.3), vec3(1.,.82,.58), h11(ch*17.));
          if (office < .5 && h11(ch*53.) > .94) lc = vec3(.5,.66,1.)*(.7 + .3*sin(uTime*3. + ch*90.));  // 电视
          float lv = .55 + .85*h11(ch*37.1), rw = office > .5 ? 4. : 1., dp = 5./bay/rw;
          vec3 Dv = -V, rd = vec3(dot(Dv, T)/bay/rw, Dv.y/fh, dot(Dv, -N)/bay/rw);
          vec3 rm = room(vec2(fract(fc.x/rw), cf.y), rd, dp, ch);
          float cur = h11(ch*23.);
          if (office < .5 && cur > .62) rm = vec3(.55,.52,.47)*(.86 + .14*sin(cf.x*44.));                // 拉着窗帘
          else if (office > .5 && cur > .72) rm *= .5 + .5*step(.5, fract(cf.y*13.));                   // 放着百叶
          // 远到一格不足一个像素时：三格 × 三层一组，亮的更少更集中，不把整面墙抹成一片灰光
          vec3 lightIn = mix(rm*lc*lv*lit, lc*litAvg*.5, farF);
          emis = lightIn*win*uWin*(sty == 9. ? 0. : 1.);
          // 沿街的店面
          if (vWP.y < 5.2 && h11(seed*77.) > .4) { float sh = h21(vec2(floor(vU/5.5), seed*91.));
            vec3 sc = sh < .5 ? vec3(1.,.8,.55) : sh < .8 ? vec3(.85,.95,1.) : sh < .93 ? vec3(.4,1.,.8) : vec3(1.,.25,.2);
            emis += sc*step(.55, sh)*smoothstep(.2, 1.2, vWP.y)*(1. - smoothstep(4.2, 5.2, vWP.y))*.3*uWin; }
          // 裙楼上零星几块招牌
          if (vWP.y < 30. && vWP.y > 6.) { vec2 sq = vec2(vU/8., vWP.y/6.), si = floor(sq); float sh = h21(si + seed*5.);
            if (sh > .955) { vec3 sc = sh < .967 ? vec3(1.,.18,.42) : sh < .978 ? vec3(.2,.9,1.) : sh < .989 ? vec3(1.,.6,.15) : vec3(.3,1.,.55);
              emis += sc*smoothstep(.5, .4, max(abs(fract(sq.x) - .5), abs(fract(sq.y) - .5)))*.7*uWin; } }
          col = mix(wall, glass, win);
        } else {
          col = alb*light*mix(1., aoV, .85) + spec;
        }

        // 波一过，灯一格一格熄掉，材质褪成素模
        emis *= (1. - smoothstep(0., .9, s - .5*h21(cell*1.7 + seed*5.)))*uLights;
        float clayA = smoothstep(0., .7, s);
        vec3 clayL = vec3(.17,.215,.205)*(.45 + .55*(N.y*.5 + .5)) + vec3(.34,.38,.36)*max(dot(N, normalize(vec3(.45,.75,.35))), 0.);
        col = mix(col, vec3(.092,.108,.104)*clayL*mix(1., aoV, .85), clayA) + emis;
        if (ground) {
          col += lampC*vec3(1.,.92,.84)*lm.r*streetOn*(mId == 9. ? .13 : .19)*(.6 + .8*vn2(vWP.xz*.05));
          // 城市边缘以外：灯火一直铺到地平线。细碎、疏密不匀，不是一排排的点
          vec2 g = vWP.xz/19.; vec2 gi = floor(g); float gh = h21(gi), gfw = max(fwidth(g.x), fwidth(g.y));
          float dens = smoothstep(.25, .75, vn2(vWP.xz*.0016 + 3.))*smoothstep(.2, .6, vn2(vWP.xz*.0058));
          float blob = smoothstep(.42, .05, length(fract(g) - .5 + (vec2(gh, h21(gi + 3.)) - .5)*.8))*step(.62, gh)*(.4 + 1.6*h21(gi + 7.));
          col += lampC*mix(blob*2.2, .32, smoothstep(.3, 1., gfw))*dens*.2*streetOn*smoothstep(uRmax - 300., uRmax + 150., rr);
        }
        // 波前在表面上留的亮线：不带每栋楼各自的偏移，是一个干净的圆
        float s0 = (uScan - min(rr, uRmax) - max(vWP.y, 0.)*.35)/uBand;
        col += vec3(.72,1.,.88)*exp(-pow(s0/.014, 2.))*.5;
        float alpha = 1.;
        // 蓝图：面涂黑，上面只留很淡的楼层线
        float inkA = smoothstep(1., 1.7, s);
        float fln = vert && !ground ? (1. - smoothstep(0., max(fw.y*1.5, .05), min(cf.y, 1. - cf.y)))*(1. - smoothstep(.3, .9, fw.y)) : 0.;
        col = mix(col, vec3(.004,.007,.007) + vec3(.5,.66,.6)*fln*.085, inkA*(ground ? 0. : 1.));

        if (!ground) {
          // 结构：面一格格删掉，留下梁柱；之后框架也删掉
          vec2 gc = vert ? fc : vWP.xz*.25, gcell = floor(gc), gf = fract(gc), gfw = fwidth(gc);
          float cellH = h21(gcell + seed*53.), dis = s - 2. - cellH*.4;
          if (dis > 0.) {
            // 梁柱：每层一道楼板，每三开间一根柱
            vec2 e = min(gf, 1. - gf), th = vert ? vec2(.2/bay, .2/fh) : vec2(.05);
            float colOn = vert ? step(abs(mod(gcell.x + step(.5, gf.x), 3.)), .5) : 1.;
            float frm = max((1. - smoothstep(th.x, th.x + gfw.x*1.5, e.x))*colOn, 1. - smoothstep(th.y, th.y + gfw.y*1.5, e.y));
            float keep = mix(frm, .1, smoothstep(.3, .8, max(gfw.x, gfw.y)))*(1. - smoothstep(.45, 1.15, dis));
            // 有多重采样时用「透明度转覆盖率」，半透明是平滑的；没有时退回到抖动
            #ifdef USE_A2C
              if (keep < .04) discard; alpha = keep;
            #else
              if (keep < bayer4(gl_FragCoord.xy)*.98 + .01) discard;
            #endif
            col = mix(col, vec3(.1,.125,.115)*(.5 + .5*aoV) + vec3(.014,.024,.021), smoothstep(0., .2, dis));
          }
        } else {
          // 地面：变成一张街区轮廓的平面图
          float gA = smoothstep(.2, 1.4, s);
          col = mix(col, vec3(.003,.005,.005), gA);
          col += gA*vec3(.3,.7,.55)*lm.g*.12*mix(1., .3, smoothstep(500., 2600., rr));
          // 人坐下来以后，脚下一圈光
          col += vec3(.035,.06,.052)*uPool*exp(-rr/360.);
        }
        // 街道上空的霾被路灯照亮一点点
        col = applyFog(col, vWP, lampC*lm.r*streetOn*.07);
        gl_FragColor = vec4(col*uVis, alpha);
      }`,
  });
  if (msaa) { mat.alphaToCoverage = true; mat.defines = { USE_A2C: 1 }; }
  // 线正好落在面上：把面往后推一点，线才不会和面抢深度
  mat.polygonOffset = true; mat.polygonOffsetFactor = 1; mat.polygonOffsetUnits = 2;

  // 线框：体块的转角、上下边和楼层线。只在「蓝图 → 点云」之间出现
  const lineMat = new THREE.ShaderMaterial({
    uniforms: U, transparent: true, depthWrite: false,
    vertexShader: /* glsl */ `
      attribute vec2 aB; varying float vS; varying float vD;
      ${GLSL_WORLD}
      void main(){ vS = stageAt(position, aB.y); vec4 mv = viewMatrix*vec4(position, 1.); vD = -mv.z; gl_Position = projectionMatrix*mv; }`,
    fragmentShader: /* glsl */ `
      uniform float uLine; varying float vS; varying float vD;
      void main(){
        // 结构阶段最亮；变成点云以后留一层很淡的线，城市的形体还读得出来
        float a = smoothstep(1., 1.7, vS)*(1. - .7*smoothstep(3.1, 4.3, vS));
        a *= .7*exp(-vD*.0006)*uLine;
        if (a < .004) discard;
        gl_FragColor = vec4(vec3(.66,.84,.78), a); }`,
  });

  // 路灯、屋顶的航空障碍灯：加色的小光点。aK.x 种类（0 路灯，1 障碍灯），aK.y 随机数
  const lampMat = new THREE.ShaderMaterial({
    uniforms: U, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      attribute vec2 aK; uniform float uPx; varying vec3 vC; varying float vA;
      ${GLSL_NOISE}
      ${GLSL_WORLD}
      void main(){
        float s = stageAt(position, .5), on = (1. - smoothstep(0., .35, s))*uLights;
        vec4 mv = viewMatrix*vec4(position, 1.); float d = -mv.z;
        float k = projectionMatrix[1][1];   // 点的大小按画面上的实际比例算（长焦时远处的灯也该大一些）
        if (aK.x < .5) {
          vC = mix(vec3(1.,.6,.26), vec3(.82,.9,1.), smoothstep(.56,.74, vn2(position.xz*.0013 + 7.)));
          vA = on*(.45 + .55*aK.y)*exp(-d*.00026);
          gl_PointSize = clamp(uPx*k*150./d, 1.1*uPx, 4.5*uPx);
        } else {
          float bl = .25 + .75*smoothstep(.55, .62, fract(uTime*.42 + aK.y));
          vC = vec3(1.,.1,.07); vA = on*bl*exp(-d*.00014);
          gl_PointSize = clamp(uPx*k*380./d, 1.4*uPx, 5.*uPx);
        }
        gl_Position = projectionMatrix*mv; }`,
    fragmentShader: /* glsl */ `
      uniform float uVis; varying vec3 vC; varying float vA;
      void main(){ float d = length(gl_PointCoord - .5)*2.; if (d > 1.) discard;
        float f = (1. - d); gl_FragColor = vec4(vC*f*f*vA*uVis*1.5, 1.); }`,
  });

  // 车流：沿街道往返的车灯。迎着镜头的是白色的前灯，背着的是红色的尾灯
  const carMat = new THREE.ShaderMaterial({
    uniforms: U, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      attribute vec4 aD; attribute vec3 aR; uniform float uPx; varying vec3 vC; varying float vA;
      ${GLSL_WORLD}
      void main(){
        float k = fract(uTime*aR.x + aR.y);
        vec3 p = position + vec3(aD.x, 0., aD.y)*aD.z*k;
        float s = stageAt(p, .5), on = (1. - smoothstep(0., .25, s))*uLights;
        vec4 mv = viewMatrix*vec4(p, 1.); float d = -mv.z;
        float toward = dot(vec2(aD.x, aD.y), normalize(cameraPosition.xz - p.xz));
        vC = toward > 0. ? vec3(1.,.93,.8)*1.2 : vec3(1.,.09,.05)*.85;
        vA = on*smoothstep(0., .04, k)*(1. - smoothstep(.96, 1., k))*exp(-d*.0003);
        gl_PointSize = clamp(uPx*projectionMatrix[1][1]*110./d, 1.*uPx, 3.6*uPx);
        gl_Position = projectionMatrix*mv; }`,
    fragmentShader: /* glsl */ `
      uniform float uVis; varying vec3 vC; varying float vA;
      void main(){ float d = length(gl_PointCoord - .5)*2.; if (d > 1.) discard;
        gl_FragColor = vec4(vC*(1. - d)*vA*uVis*1.3, 1.); }`,
  });

  // 天空：只有平滑的渐变和几颗星
  const skyMat = new THREE.ShaderMaterial({
    uniforms: U, side: THREE.BackSide, depthWrite: false, depthTest: false,
    vertexShader: /* glsl */ `varying vec3 vD; void main(){ vD = position; vec4 p = projectionMatrix*viewMatrix*vec4(position + cameraPosition, 1.); gl_Position = p.xyww; }`,
    fragmentShader: /* glsl */ `
      varying vec3 vD;
      ${GLSL_NOISE}
      ${GLSL_WORLD}
      void main(){
        vec3 d = normalize(vD);
        vec3 c = d.y > 0. ? skyCol(d) : fogCol(d);
        vec3 s3 = floor(d*240.); float st = step(.9982, h11(dot(s3, vec3(1.,57.,113.))));
        c += vec3(.5,.6,.7)*st*smoothstep(.2, .6, d.y)*.14*uLights;
        c += (h21(gl_FragCoord.xy) - .5)*.0016;   // 一点点抖动，免得平滑的渐变在屏幕上出色阶
        gl_FragColor = vec4(c*uVis, 1.); }`,
  });

  // 光幕：扫描波的波前。一圈向外走的光，底边最亮，往上淡出；它越高越往里收（高处晚一点被扫到）
  const curtainMat = new THREE.ShaderMaterial({
    uniforms: U, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      uniform float uScan; uniform vec2 uOrigin; varying float vY; varying float vA;
      void main(){ float y = position.y*520.; vY = position.y; vA = atan(position.z, position.x);
        vec3 p = vec3(uOrigin.x + position.x*(uScan - y*.35), y, uOrigin.y + position.z*(uScan - y*.35));
        gl_Position = projectionMatrix*viewMatrix*vec4(p, 1.); }`,
    fragmentShader: /* glsl */ `
      uniform float uScan, uCurtain, uTime; varying float vY; varying float vA;
      void main(){
        float base = exp(-vY*26.), body = exp(-vY*3.2)*(.5 + .5*step(.5, fract(vY*90. - uTime*.35)));
        float seg = .82 + .18*step(.5, fract(vA*uScan/9.));
        float a = (base*.8 + body*.036)*seg*uCurtain;
        if (a < .002) discard;
        gl_FragColor = vec4(vec3(.62,1.,.86)*a, 1.); }`,
  });
  return { mat, lineMat, lampMat, carMat, skyMat, curtainMat };
}
