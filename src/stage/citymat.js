// 城市材质：夜里的大都市，以及扫描波经过之后的几个状态。
//
// 夜景的原则：
//   · 主塔石肋洗墙光、窗内灯光与地面车辆形成不同层级。
//   · 立面是分层的：竖向构件和窗下墙有宽度、受光，口沿上有一道细的亮边；玻璃退在里面，映出天和城市自己的灯，
//     每一格玻璃的角度略有不同。所以暗着的楼也看得见结构和材质。
//   · 亮着的窗不是一块平的色块：按视线算出看到的是天花、墙还是地面（室内视差），窗里有进深；有的拉着窗帘、放着百叶。
//     写字楼是某几层里一段一段连着亮，住宅是一户一户亮。亮度压在不过曝的范围里。
//   · 屋顶有设备和机房（几何体），屋面有深浅不一的分块。
//   · 层云、地面薄雾和远城的投影共享 atmosphere.js。
//
// 每个像素按它离房间的水平距离算出自己所处的阶段 s（扫描波从房间向外走，每 uBand 米一个阶段）：
//   s < 0   实体
//   0       波前：一道光幕扫过（city.js 里的 curtain），表面上留一条细亮线
//   0 … 1   素模：灯一格一格熄掉，材质褪成石墨色的模型
//   1 … 2   蓝图：面涂黑，轮廓线和楼层线亮起来。面还在，所以后面的线被前面的楼挡住（消隐线），读得清
//   2 … 3   结构：保留暗色遮挡面，楼板和转角成为主要轮廓
//   3 … 4   线框都市。随后同一批边沿弧线飞到巨人的剖面，窗格沿着相同的轨道汇入
// 地面不删除：街道的光褪去，换成一张街区轮廓的平面图。
//
// 数据的颜色：扫描波一过，世界只有一种颜色——白绿色的线条和点，像《黑客帝国》里的虚拟都市。
// 波前、光幕、素模上的亮边、蓝图的线、梁柱框架、线框、地面的平面图、点云都用它（GLSL 里的 JADE）。
// 蓝色的线、琥珀色的波前、按窗灯上色的彩色点都会让城市读不出来，也太花：保持单色。
import * as THREE from 'three';
import { FLIGHT, GLSL_FLIGHT } from './contours.js';
import { AIR, CLOUDS, HORIZON } from './atmosphere.js';
import { STREET_GLSL } from './streets.js';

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
#define JADE vec3(.56,1.,.82)
uniform float uScan, uBand, uRmax, uTime, uVis, uFogD, uFogH, uLights, uLine, uPool, uDome, uFront, uHold;
uniform vec2 uOrigin;
uniform vec3 uFogC, uSkyZen, uSkyHor, uSkyGlow;
// 城市边缘以外的灯海在波走到城市边缘时一起转化
float stageAt(vec3 wp, float seed){
  return (uScan - min(length(wp.xz - uOrigin), uRmax) - max(wp.y, 0.)*.35 + (seed - .5)*uBand*.3)/uBand;
}
${AIR}
`;

export function makeCityMaterials({ U, msaa = true }) {
  U.uInterior = { value: 1 }; U.uDraw = { value: 1 };
  U.uCityEnv = { value: null }; U.uProbe = { value: 0 }; U.uTrim = { value: 1 };
  U.uMorph = { value: 0 }; U.uBend = { value: 1 }; U.uLift = { value: 1 };
  U.uFlightLight = { value: 1 }; U.uStructure = { value: 1 };
  U.uReflection = { value: 1 }; U.uFront = { value: 1 }; U.uClay = { value: 1 }; U.uPlan = { value: 1 }; U.uHold = { value: 1 };
  const mat = new THREE.ShaderMaterial({
    uniforms: U, side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec4 aA; attribute vec2 aUV; attribute vec4 aB;
      varying vec4 vA; varying float vU, vAlong; varying vec4 vB; varying vec3 vWP; varying vec3 vN;
      uniform vec2 uOrigin;
      ${GLSL_FLIGHT}
      void main(){ vA = aA; vU = aUV.x*.1; vAlong = aUV.y*.1; vB = aB; vWP = position; vN = normal;
        vec3 wp = position;
        // 抬起时深度体随楼板走，折弯之前再撤去，避免一下透出成片背线。
        if (uMorph > .0 && position.y > -.1 && abs(aA.z*255.-10.5) > 2.) {
          float p = min(.185,travelAt(aB.z));
          wp = fly(position,position,p,(aA.y-.5)*6.2831853,position.y);
        }
        gl_Position = projectionMatrix*viewMatrix*vec4(wp, 1.); }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D uLM; uniform float uLMScale, uWin, uWinAA, uStreet, uReflection, uClay, uPlan, uInterior; uniform vec3 uMoon;
      uniform samplerCube uCityEnv; uniform float uProbe, uTrim;
      varying vec4 vA; varying float vU, vAlong; varying vec4 vB; varying vec3 vWP; varying vec3 vN;
      ${GLSL_NOISE}
      // [a, b] 这一段盖住了以 x 为中心、宽 w 的一个像素的几成（盒式滤波）
      float boxCov(float x, float a, float b, float w){ return clamp((min(x + .5*w, b) - max(x - .5*w, a))/w, 0., 1.); }
      ${GLSL_WORLD}
      ${HORIZON}
      ${STREET_GLSL}
      ${GLSL_FLIGHT}
      // 映在玻璃里的东西：天，和城市自己的灯（地平线附近一带稀疏的光点）
      vec3 envRefl(vec3 R){
        vec3 c = R.y > 0. ? skyCol(R) : mix(uFogC, vec3(.014,.02,.021)*uLights, .7);
        vec2 q = vec2(atan(R.z, R.x)*40., R.y*52.), qi = floor(q);
        float pt = step(.84, h21(qi))*smoothstep(.48, .08, length(fract(q) - .5));
        float ridge = .016 + .065*vn2(vec2(floor(q.x*1.7), 3.));
        c *= mix(.43,1.,smoothstep(ridge-.007,ridge+.003,R.y));
        return (c + mix(vec3(1.,.6,.32), vec3(.72,.94,.9), step(.6, h21(qi + 5.)))*pt*exp(-abs(R.y + .04)*8.)*.19*uLights)*uReflection;
      }
      // 亮着的房间（室内视差）：p 是窗格里的位置，rd 是视线（x 沿立面、y 向上、z 进屋），dp 是进深
      vec3 room(vec2 p, vec3 rd, float dp, float h){
        rd.z = max(rd.z, .05);
        float tx = (rd.x > 0. ? 1. - p.x : p.x)/max(abs(rd.x), 1e-4), ty = (rd.y > 0. ? 1. - p.y : p.y)/max(abs(rd.y), 1e-4), tz = dp/rd.z;
        float t = min(tx, min(ty, tz)); vec3 q = vec3(p, 0.) + rd*t;
        vec3 c = t == tz ? vec3(.46,.44,.4)*(.6 + .5*h11(h*7.3))*(.72 + .28*step(.5, h21(floor(q.xy*vec2(3., 2.)) + h*31.)))
               : t == ty ? (rd.y > 0. ? vec3(1.2,1.15,1.05) : vec3(.2,.19,.17))
               : vec3(.36,.34,.31);
        // 侧墙、吊顶嵌灯、内隔墙和一排临窗桌面，全部使用室内局部的透视坐标。
        float detail = uInterior*(1.-smoothstep(160.,700.,distance(cameraPosition,vWP)));
        if (detail > .001) {
          vec3 inner = c;
          if (t == ty && rd.y > 0.) {
            vec2 lamp = abs(fract(vec2(q.x*3.,q.z/dp*2.))-.5);
            inner = vec3(.35 + 1.6*(1.-smoothstep(.13,.2,max(lamp.x*.57,lamp.y))));
          } else if (t == tz) {
            float panel = step(.6,fract(q.x*3.+h)) * step(q.y,.78);
            inner *= 1.-panel*.46;
            inner *= .66+.48*q.y;
          } else inner *= .55+.35*q.y;
          vec2 desk = p + rd.xy*.36*dp/rd.z;
          if (t > dp*.36/rd.z) {
            float x = fract(desk.x*3. + h);
            float edge = smoothstep(.00,.055,x)*(1.-smoothstep(.93,.98,x));
            float screen = step(.28,x)*step(x,.62)*step(.305,desk.y)*step(desk.y,.474);
            float stem = step(abs(x-.45),.024)*step(desk.y,.315);
            float surface = edge*step(desk.y,.263)*step(.222,desk.y);
            float pedestal = step(.65,x)*step(x,.89)*step(desk.y,.24);
            float leg = step(.081,x)*step(x,.104)*step(desk.y,.24);
            inner *= 1.-.91*max(max(screen,stem),max(leg,max(surface,pedestal)));
          }
          if (t > dp*.54/rd.z) {
            vec2 rear = p + rd.xy*.54*dp/rd.z;
            float chair = length((vec2(fract(rear.x*3.+h),rear.y)-vec2(.62,.235))*vec2(6.,8.));
            inner *= .4+.6*smoothstep(.92,1.05,chair);
          }
          if (t == tz) {
            float seam = abs(fract(q.x*4.+h)-.5);
            inner *= (.75+.25*smoothstep(.01,.045,seam))*(.6+.4*smoothstep(0.,.08,q.y));
            inner += .055*exp(-pow(abs(q.y-.79)*65.,2.))*(1.-step(.82,q.x));

          }
          c = mix(c,inner,detail);
        }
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
        if (uProbe == 0. && rr < 52. && !ground) discard;
        float s = stageAt(vWP, ground ? .5 : seed);
        // 扫描时高架先褪去，避免空中的桥面遮住街道蓝图。
        if(ground && sty>=47. && s>.95) discard;
        // 蓝图阶段保留暗色的遮挡面，避免后排的线透过前排楼体。
        if (!ground && s >= 2.6) {
          float progress = travelAt(vB.z);
          if (progress > .185) discard;
          float weight = 1.-smoothstep(.118,.185,progress);
          #ifndef USE_A2C
            if (bayer4(gl_FragCoord.xy) >= weight) discard;
          #endif
          vec3 ink = mix(vec3(.002,.006,.005),vec3(.012,.029,.023),max(0.,N.y));
          gl_FragColor = vec4(ink*uVis,weight);
          return;
        }
        vec3 lm = texture2D(uLM, vWP.xz*uLMScale + .5).rgb;

        // 立面坐标：横向按开间、竖向按层
        vec2 fc = vec2(vU/bay, ground ? 0. : vAlong*.1+.12), cell = floor(fc), cf = fract(fc), fw = fwidth(fc);
        float ch = h21(cell + seed*71.), flr = h11(cell.y*7.31 + seed*29.);
        // 一格只有两三个像素宽时，每个像素只取到一格的亮灭，镜头一动就在格与格之间跳，整片窗灯一闪一闪。
        // 所以一格窄到三四个像素就开始换成一组窗的平均亮度（uWinAA 越大换得越早，Direct：窗灯远景过滤）
        float farF = smoothstep(.36, .88, max(fw.x, fw.y)*uWinAA);
        float bl = h11(seed*13.7), tk = h11(seed*57.3);
        float office = (sty == 2. || sty == 3. || sty == 4. || sty == 6.) ? 1. : 0.;

        // ---------- 光 ----------
        vec3 amb = mix(vec3(.01,.011,.011), vec3(.049,.079,.082), N.y*.5 + .5);
        vec3 light = amb + vec3(.19,.27,.26)*max(dot(N, uMoon), 0.);
        light += vec3(.016,.014,.012)*exp(-rr/800.)*(1. - .5*abs(N.y))*uLights;        // 市中心的光漫到附近的墙上
        vec3 lampC = mix(vec3(1.,.56,.24), vec3(.74,.93,.88), smoothstep(.56,.74, vn2(vWP.xz*.0013 + 7.)));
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
          alb = mix(alb, vec3(.202,.206,.22), .61)*(.75 + .5*vn2(vWP.xz*.5)); alb = mix(alb, vec3(.05) + .12*rh, step(.7, rh)*smoothstep(.5, .4, max(abs(fract(rq.x) - .5), abs(fract(rq.y) - .5)))*(1. - smoothstep(.3, .8, fwidth(rq.x)))); }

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
          vec3 glass = vec3(.009,.017,.019)*light*4. + envRefl(reflect(-V, Ng))*fres*tint*1.5*(.45 + .55*reveal);
          // 夜幕下相邻建筑和窗灯在幕墙上的二次映像。由反射方向投向虚拟街谷。
          float nearWall = 1.-smoothstep(380.,1550.,distance(vWP,cameraPosition));
          if (nearWall > .0 && uProbe > .0) {
            vec3 warp = T*sin(cf.x*6.283)*.004 + vec3(0.,sin(cf.y*6.283)*.005,0.);
            vec3 refl = reflect(-V,normalize(Ng+warp));
            // 从塔顶实拍的城市立方体。按玻璃相对探针的位置修正近处楼群的视差。
            vec3 offset = vWP - vec3(uOrigin.x,401.5,uOrigin.y);
            // 由玻璃粗糙度和像素覆盖决定采样级别，避免相邻窗格法线跳变把倒影抹平。
            float mip=clamp(.24+1.6*max(fw.x,fw.y)+.44*tk,0.,4.);
            vec3 reflected=textureLod(uCityEnv,refl+offset*.00078,mip).rgb;
            float luma = dot(reflected,vec3(.24,.68,.08));
            reflected = mix(reflected,vec3(luma),.42)/(1.+2.6*luma);
            float border = min(min(cf.x,1.-cf.x),min(cf.y,1.-cf.y));
            float seal = smoothstep(.027,.09,border);
            glass = mix(glass, glass*(.38+.31*ch)*(.55+.45*seal)
                    + reflected*tint*uReflection*(.49+1.23*fres)*(.5+.5*seal),nearWall);
          }
          // 斜向云隙在整张幕墙上形成连贯的冷反光。楼板遮住低角度的反射。
          vec3 reflectedRay = reflect(-V, Ng);
          float sheen = exp(-abs(reflectedRay.y-.04)*6.5);
          float side = pow(max(.0,dot(reflectedRay,normalize(vec3(-.52,.09,-.85)))),6.);
          float sheenK = (.19+.81*side)*sheen*(.32+.68*smoothstep(36.,215.,vWP.y));
          glass += vec3(.23,.36,.36)*sheenK*(.28+fres)*uReflection*(.56+.53*ch);
          // 外侧镀膜玻璃上横过天光的竖向反射。连续几跨共享反光，横向接缝打断倒影。
          float az=dot(reflectedRay,vec3(-.6,0.,-.8));
          float shard=exp(-abs(az-.73)*17.)+.52*exp(-abs(az+.51)*23.);
          float fleck=.65+.35*vn2(vec2(fc.x*.37,seed*14.));
          float coated=office*nearWall*smoothstep(38.,190.,vWP.y)*fleck*reveal;
          glass+=uReflection*vec3(.12,.28,.295)*coated*shard*(.45+.55*sheen);
          // 亮着的房间
          float lit, litAvg;
          if (office > .5) { float pA = mix(.13, .48, bl*bl), act = step(1. - pA, flr);
            lit = max(act*smoothstep(.42, .48, vn2(vec2(cell.x*.28 + flr*37., cell.y*.9 + seed*11.))), step(.982, ch)); litAvg = pA*.58 + .018; }
          else { float pR = mix(.12, .4, bl); lit = step(1. - pR, ch); litAvg = pR; }
          vec3 lc = office > .5 ? (tk < .26 ? vec3(.94,.82,.63) : tk < .82 ? vec3(.82,1.,.97) : vec3(.55,.84,.81)) : mix(vec3(1.,.66,.36), vec3(1.,.84,.62), h11(ch*17.));
          if (office < .5 && h11(ch*53.) > .94) lc = vec3(.6,.86,.9)*(.7 + .3*sin(uTime*3. + ch*90.));  // 电视
          float lv = .31 + 2.17*pow(h11(ch*37.1),1.8), rw = office > .5 ? 4. : 1., dp = 5./bay/rw;
          vec3 Dv = -V, rd = vec3(dot(Dv, T)/bay/rw, Dv.y/fh, dot(Dv, -N)/bay/rw);
          float groupSeed = h21(vec2(floor(fc.x/rw),cell.y) + seed*71.);
          // 顶层下方的两间值班室。暗窗也透出环境光下的室内隔断。
          if (rr < 10. && vWP.y > 391. && sty == 3.) {
            lit = step(.5,cell.x)*step(cell.x,3.5)*step(106.,cell.y);
            lc = vec3(.89,.95,.86); lv = .48+.18*ch;
          }
          vec3 rm = room(vec2(fract(fc.x/rw), cf.y), rd, dp, groupSeed);
          // 会议层吊顶的内缘反光。与楼层的亮灭同步，缩到一个像素以下时按覆盖率过滤。
          float slot=boxCov(cf.y,.795,.879,max(.001,fw.y));
          rm+=vec3(1.,1.,.91)*office*slot*(.61+.54*groupSeed);
          float cur = h11(ch*23.);
          if (office < .5 && cur > .62) {
            float fold = .87+.13*sin(cf.x*44.)*(1.-smoothstep(.03,.12,fw.x));
            float cloth = 1.-smoothstep(.3,.35,abs(cf.x-.5))*(1.-step(.83,cur));
            rm = mix(rm,vec3(.38,.36,.33)*fold*(.37+.8*cf.y),cloth);
          }                // 拉着窗帘
          else if (office > .5 && cur > .66) {
            float slat = .5+.5*cos(cf.y*125.66);
            float lowered = smoothstep(cur*.58-.24,cur*.58-.21,cf.y);
            rm *= 1.-lowered*(.49+.25*slat*(1.-smoothstep(.01,.05,fw.y)));
          }
          glass += nearWall*uInterior*rm*vec3(.024,.043,.04)*(.2+.8*groupSeed)*reveal;
          // 远到一格不足一个像素时：三格 × 三层一组，亮的更少更集中，不把整面墙抹成一片灰光
          // 远景缩小到窗宽不足一个像素时，改用一组办公室的占用率。
          // 保留若干亮层和暗楼的剪影，不把掠射角的一整面墙平均成亮矩形。
          vec2 district = floor(fc/vec2(5.,2.));
          float block = h21(district+seed*89.);
          float occupancy = smoothstep(1.-litAvg-.035,1.-litAvg+.035,block);
          float band = .16 + .84*smoothstep(.16,.45,flr);
          float grouped = occupancy*band*(.16+.34*tk) + litAvg*.022;
          // 一组（5 格 × 2 层）本身也会窄到一个像素以下：那时再换成整面墙的平均亮度，不然它一样会闪
          float horizontal = max(smoothstep(.55,2.1,fw.y), smoothstep(.22,.55,max(fw.x/5., fw.y/2.)*uWinAA));
          // 远处仍能分清楼层时，横向按办公室取平均，纵向保留窗下墙与灯槽。
          float row = boxCov(cf.y, fr.y, .91, max(.001,fw.y));
          float strip = boxCov(cf.y,.77,.86,max(.001,fw.y));
          float occupied = step(1.-litAvg*1.52,flr)*smoothstep(.3,.56,groupSeed);
          float deskLight = (.16+.60*ch)*row + 1.13*strip;
          float layer = (occupied+.16*step(.92,ch))*deskLight;
          float averaged = mix(layer,grouped,smoothstep(.22,.59,fw.y*uWinAA));
          vec3 lightIn = mix(rm*lc*lv*lit*(1.-.27*nearWall),lc*mix(averaged,litAvg*.088,horizontal),farF);
          lightIn *= 1.-.7*smoothstep(.45,1.,1.-abs(dot(N,V)));
          emis = lightIn*win*uWin*(sty == 9. ? 0. : 1.);
          // 沿街的店面
          // 店面和招牌按一个像素里被盖住了几成来亮：远处一条店面只有零点几个像素高，
          // 硬边的话镜头挪一点它就在亮和灭之间跳。窄到一个像素以下时是一道淡细线，平滑地移动
          float fyW = max(fwidth(vWP.y), 1e-4)*uWinAA;
          if (vWP.y < 5.2 + fyW && h11(seed*77.) > .4) { float sh = h21(vec2(floor(vU/5.5), seed*91.));
            vec3 sc = sh < .5 ? vec3(1.,.8,.55) : sh < .8 ? vec3(.86,.96,.94) : sh < .93 ? vec3(.5,1.,.8) : vec3(1.,.66,.34);
            float shopF = smoothstep(.07, .22, fwidth(vU/5.5)*uWinAA), shopX = mix(step(.55, sh), .45, shopF);   // 一家店窄过十来个像素就用一排店的平均
            sc = mix(sc, vec3(.86,.9,.8), shopF);
            emis += sc*shopX*boxCov(vWP.y, .7, 4.7, fyW)*.3*uWin; }
          // 裙楼上零星几块招牌：小到七八个像素就淡掉（又小又亮的方块最显闪）
          if (vWP.y < 30. && vWP.y > 6.) { vec2 sq = vec2(vU/8., vWP.y/6.), si = floor(sq); float sh = h21(si + seed*5.);
            if (sh > .955) { vec3 sc = sh < .967 ? vec3(.9,.97,.94) : sh < .978 ? vec3(.5,1.,.8) : sh < .989 ? vec3(1.,.66,.3) : vec3(.42,.95,.72);
              vec2 sw = max(fwidth(sq), vec2(1e-4))*uWinAA;
              emis += sc*boxCov(fract(sq.x), .07, .93, sw.x)*boxCov(fract(sq.y), .07, .93, sw.y)*(1. - smoothstep(.06, .16, max(sw.x, sw.y)))*.7*uWin; } }
          col = mix(wall, glass, win);
        } else {
          // 实体金属构件在掠射角接住天光，给退台下暗着的门窗勾出边缘。
          float rim = pow(1.-clamp(dot(N,V),0.,1.),2.);
          float lift = 1.-smoothstep(220.,940.,distance(vWP,cameraPosition));
          float metal = mId==2. ? 1. : .24;
          // 近处的金属压顶和檐板接住横向的冷光。
          float glint=pow(max(dot(reflect(-V,N),normalize(vec3(-.74,.27,.61))),0.),14.);
          if (!ground) spec+=vec3(.18,.35,.31)*lift*aoV*glint*metal*uReflection;
          spec += vec3(.044,.069,.064)*lift*aoV*(.26+rim)*metal*uReflection;
          if (lift > .0 && !ground) {
            // 预制挂板的咬口、金属的倒边和屋面砖缝，宽度按屏幕像素过滤。
            vec2 tile = (vert ? vec2(vU/1.55,vAlong*.1) : vWP.xz/1.12);
            vec2 fwT = max(fwidth(tile),vec2(.0001));
            vec2 groove = 1.-smoothstep(vec2(.002),fwT+.009,abs(fract(tile+.5)-.5));
            float joint = max(groove.x*step(.00011,fwT.x),groove.y);
            float detail = lift*(1.-smoothstep(.025,.15,max(fwT.x,fwT.y)))*uTrim;
            alb *= 1.+detail*(.14*vn2(vWP.xz*9.+vWP.y*11.)-.65*joint);
            vec2 line = 1.-smoothstep(vec2(.0),fwT+.014,abs(fract(tile+.48)-.5));
            spec += vec3(.056,.08,.075)*detail*metal*(line.y+line.x*step(.00011,fwT.x))*(.35+rim);
          }
          if (mId==16.) emis=vec3(.64,.92,.81)*uWin*.87;
          if (mId==17.) {
            float up=pow(1.-aoV,2.);
            emis=vec3(.47,.79,.72)*uWin*(.043+1.55*up);
          }
          col = alb*light*mix(1., aoV, .85) + spec;
        }

        // 被门厅和临街商铺反照的柱脚。照度按街口分布，不沿整个街区均匀抬亮。
        if (!ground && vWP.y<58.) {
          float foot = exp(-abs(vWP.y-7.)*.103);
          col += lampC*streetOn*foot*lm.r*(.14+.42*tk)*aoV;
        }
        // 波一过，灯一格一格熄掉，材质褪成素模
        emis *= (1. - smoothstep(0., .9, s - .5*h21(cell*1.7 + seed*5.)))*uLights;
        float clayA = smoothstep(0., .7, s);
        vec3 clayL = vec3(.17,.215,.205)*(.45 + .55*(N.y*.5 + .5)) + vec3(.34,.38,.36)*max(dot(N, normalize(vec3(.45,.75,.35))), 0.);
        col = mix(col, clayL*mix(1., aoV, .85)*.5*uClay, clayA) + emis;
        if (ground) {
          col = mix(streetSurface(mId, sty, vU, vAlong, aoV, lm, lampC, streetOn), col, clayA);
          // 城市边缘以外：灯火一直铺到地平线。细碎、疏密不匀，不是一排排的点
          vec2 g = vWP.xz/19.; vec2 gi = floor(g); float gh = h21(gi), gfw = max(fwidth(g.x), fwidth(g.y));
          float dens = smoothstep(.25, .75, vn2(vWP.xz*.0016 + 3.))*smoothstep(.2, .6, vn2(vWP.xz*.0058));
          float blob = smoothstep(.42, .05, length(fract(g) - .5 + (vec2(gh, h21(gi + 3.)) - .5)*.8))*step(.62, gh)*(.4 + 1.6*h21(gi + 7.));
          col += lampC*mix(blob*2.2, .32, smoothstep(.12, .45, gfw))*dens*.2*streetOn*smoothstep(uRmax - 300., uRmax + 150., rr);
        }
        // 波前在表面上留的亮线：不带每栋楼各自的偏移，是一个干净的圆
        float s0 = (uScan - min(rr, uRmax) - max(vWP.y, 0.)*.35)/uBand;
        col += JADE*exp(-s0*s0/.00012)*1.15*uFront;
        float alpha = 1.;
        // 蓝图：面涂黑，上面只留很淡的楼层线
        float inkA = smoothstep(1., 1.7, s);
        float fln = vert && !ground ? (1. - smoothstep(0., max(fw.y*1.5, .05), min(cf.y, 1. - cf.y)))*(1. - smoothstep(.3, .9, fw.y)) : 0.;
        col = mix(col, vec3(.003,.008,.007) + JADE*fln*.16*uLine, inkA*(ground ? 0. : 1.));

        if (!ground) {
          // 立面网格逐层收细，露出真实的楼板边、转角与退台。
          float f = smoothstep(1.7,2.6,s);
          vec3 ink = mix(vec3(.002,.006,.005),vec3(.012,.029,.023),max(0.,N.y));
          col = mix(col,ink,f);
        } else {
          // 地面：变成一张街区轮廓的平面图
          float gA = smoothstep(.2, 1.4, s);
          col = mix(col, vec3(.002,.005,.004), gA);
          if(sty>=47.) alpha=1.-smoothstep(.18,.95,s);
          float roads = .047*lm.g + .093*lm.b;
          col += gA*(1.-smoothstep(.0,.19,uMorph))*JADE*roads*uLine*uPlan;
          // 人坐下来以后，脚下一圈光
          col += vec3(.016,.05,.04)*uPool*exp(-rr/452.);
        }
        // 沿路灯光照图的大尺度采样模拟局部悬浮水雾，隔街也能感受到光池。
        float warm=exp(-max(0.,vWP.y)/43.)*streetOn;
        if(warm>.015 && rr<uRmax) {
          float pool=textureLod(uLM,vWP.xz*uLMScale+.5,3.).r;
          col+=lampC*warm*pool*.27;
        }
        // 街道上空的霾被路灯照亮一点点
        col = mix(applyFog(col,vWP,lampC*lm.r*streetOn*.055),col,ground ? 0. : smoothstep(1.7,2.6,s));
        if(ground && rr>uRmax) {
          // 远处地面在几何边界之前过渡到天空的同一色值。
          col=mix(col,fogCol(-V),smoothstep(5800.,9100.,rr));
          col=farCity(col,-V,length(cameraPosition.xz-vWP.xz));
        }
        // 局部雾带在世界空间采样，视线穿过谷地时有视差，倒滚回到原位。
        if (uDome>.001 && s<1.7) {
          float dist=distance(cameraPosition,vWP);
          vec3 sampleP=cameraPosition-V*min(dist*.76,1640.);
          float noise=vn2(sampleP.xz*.0032+sampleP.y*.0041);
          float wisp=vn2(sampleP.xz*.009+sampleP.y*.016+noise);
          float cloud=smoothstep(.32,.77,.67*noise+.33*wisp);
          float bank=exp(-abs(sampleP.y-105.-noise*48.)*.011);
          float cover=uDome*smoothstep(480.,2100.,dist)*bank*cloud*(1.-smoothstep(3000.,5950.,dist));
          // 云隙投下斜向冷光，浓度由光路穿过的薄雾决定。
          float crosswind=dot(sampleP.xz,vec2(.6,.8))-.37*sampleP.y;
          float penumbra=smoothstep(.22,.81,vn2(vec2(crosswind*.0054,3.7)));
          vec3 mistColor=uSkyGlow*vec3(1.76,1.56,1.38)*(.48+1.36*penumbra);
          col=mix(col,mistColor,cover*.72*(1.-smoothstep(0.,1.7,s))*clamp(uFogD*2041.,0.,1.));
        }
        gl_FragColor = vec4(col*uVis, alpha);
      }`,
  });
  if (msaa) { mat.alphaToCoverage = true; mat.defines = { USE_A2C: 1 }; }
  // 线正好落在面上：把面往后推一点，线才不会和面抢深度
  mat.polygonOffset = true; mat.polygonOffsetFactor = 1; mat.polygonOffsetUnits = 2;

  // 同一批 GL_LINES 从城市一直画到人偶。每条建筑边最终成为一段真实的水平剖线。
  const lineMat = new THREE.ShaderMaterial({
    uniforms: U, transparent: true, depthWrite: false,
    vertexShader: /* glsl */ `
      attribute vec2 aB; attribute vec3 aLanding, aTravel;
      varying vec3 vColor; varying float vAlpha;
      uniform float uFlightLight, uStructure, uDraw;
      ${GLSL_WORLD}
      ${GLSL_FLIGHT}
      void main(){
        float s = stageAt(position,aB.y);
        float p = travelAt(aB.x);
        // 稀疏的立柱边在折向人物时首尾有相位差，其余楼层线保留原本的相对位置。
        float pull = smoothstep(.28,.54,p)*(1.-smoothstep(.72,.985,p));
        float lead = step(.5,aTravel.y)*step(.79,fract(aB.y*121.37+.024*aTravel.z));
        float dt = pull*lead*uDraw*.024*sign(position.y-aTravel.z);
        vec3 w = fly(position,aLanding,p+dt,aTravel.x,aTravel.z);
        vec4 mv = viewMatrix*vec4(w,1.);
        float dist = max(-mv.z,1.);
        float fog = exp(-.00051*dist);
        float vertical = aTravel.y;
        float city = mix(.92*uStructure,1.49,vertical)*mix(1.,uHold,smoothstep(2.2,3.6,s));
        float fold = smoothstep(.17,.51,p), settle = smoothstep(.76,.985,p);
        float leave = smoothstep(.025,.14,p);
        float weight = mix(city*(1.-.89*leave),mix(.064,.115,vertical)*uFlightLight,fold);
        weight += lead*pull*.094*uFlightLight;
        weight = mix(weight,.86*uFlightLight,settle);
        float release = 1.-smoothstep(0.,.12,uMorph - (1.-${FLIGHT})*aB.x - ${FLIGHT});
        vAlpha = smoothstep(.9,1.5,s)*uLine*weight*fog*release*(1.-.44*smoothstep(2250.,3600.,dist)*(1.-fold));
        vColor = mix(JADE,vec3(.88,1.,.94),vertical*.49+.27*settle);
        gl_Position = projectionMatrix*mv;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vColor; varying float vAlpha;
      void main(){
        if (vAlpha < .002) discard;
        gl_FragColor = vec4(vColor,clamp(vAlpha,0.,1.));
      }`,
  });

  // 路灯、屋顶的航空障碍灯：加色的小光点。aK.x 种类（0 路灯，1 障碍灯），aK.y 随机数
  const lampMat = new THREE.ShaderMaterial({
    uniforms: U, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      attribute vec2 aK; uniform float uPx, uStreet; varying vec3 vC; varying float vA;
      ${GLSL_NOISE}
      ${GLSL_WORLD}
      void main(){
        float s = stageAt(position, .5), on = (1. - smoothstep(0., .35, s))*uLights;
        vec4 mv = viewMatrix*vec4(position, 1.); float d = -mv.z;
        float k = projectionMatrix[1][1];   // 点的大小按画面上的实际比例算（长焦时远处的灯也该大一些）
        if (aK.x < .5) {
          vC = mix(vec3(1.,.6,.26), vec3(.82,.9,1.), smoothstep(.56,.74, vn2(position.xz*.0013 + 7.)));
          vA = on*uStreet*(.45 + .55*aK.y)*exp(-d*.00026);
          // 远处的灯比一个像素还小：直接画 1 个像素，镜头一动它就在像素之间跳，一闪一闪。
          // 至少画 3 个像素宽，亮度按面积折回去（和原来画 1 个像素时一样亮），不再闪
          float sz = max(uPx*k*150./d, 1.1*uPx), drawn = clamp(sz, 3.*uPx, 4.5*uPx);   // sz：原来画的大小
          vA *= (sz/drawn)*(sz/drawn);
          gl_PointSize = drawn;
        } else {
          float bl = .25 + .75*smoothstep(.55, .62, fract(uTime*.42 + aK.y));
          vC = vec3(1.,.1,.07); vA = on*bl*exp(-d*.00014);
          float sz = max(uPx*k*380./d, 1.4*uPx), drawn = clamp(sz, 3.*uPx, 5.*uPx);
          vA *= (sz/drawn)*(sz/drawn);
          gl_PointSize = drawn;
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
      attribute vec4 aD; attribute vec3 aR; uniform float uPx, uStreet; varying vec3 vC; varying float vA;
      ${GLSL_WORLD}
      void main(){
        float k = fract(uTime*aR.x + aR.y);
        vec3 p = position + vec3(aD.x, 0., aD.y)*aD.z*k;
        float s = stageAt(p, .5), on = (1. - smoothstep(0., .25, s))*uLights;
        vec4 mv = viewMatrix*vec4(p, 1.); float d = -mv.z;
        float toward = dot(vec2(aD.x, aD.y), normalize(cameraPosition.xz - p.xz));
        vC = toward > 0. ? vec3(1.,.93,.8)*2.6 : vec3(1.,.12,.04)*1.94;
        vA = on*uStreet*smoothstep(0., .04, k)*(1. - smoothstep(.96, 1., k))*exp(-d*.0003);
        float sz = max(uPx*projectionMatrix[1][1]*326./d, 1.25*uPx), drawn = clamp(sz, 3.*uPx, 4.5*uPx);   // 同路灯：不画比 3 像素小的点
        vA *= (sz/drawn)*(sz/drawn);
        gl_PointSize = drawn;
        gl_Position = projectionMatrix*mv; }`,
    fragmentShader: /* glsl */ `
      uniform float uVis; varying vec3 vC; varying float vA;
      void main(){ float d = length(gl_PointCoord - .5)*2.; if (d > 1.) discard;
        gl_FragColor = vec4(vC*(1. - d)*vA*uVis*1.3, 1.); }`,
  });

  // 夜空、云隙和极远处的天际线
  const skyMat = new THREE.ShaderMaterial({
    uniforms: U, side: THREE.BackSide, depthWrite: false, depthTest: true,
    vertexShader: /* glsl */ `varying vec3 vD; void main(){ vD = position; vec4 p = projectionMatrix*viewMatrix*vec4(position + cameraPosition, 1.); gl_Position = p.xyww; }`,
    fragmentShader: /* glsl */ `
      varying vec3 vD;
      ${GLSL_NOISE}
      ${GLSL_WORLD}
      ${HORIZON}
      ${CLOUDS}
      void main(){
        vec3 d = normalize(vD);
        vec3 c = farCity(vault(d),d,20000.);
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
      uniform float uScan, uCurtain, uTime, uFront; varying float vY; varying float vA;
      void main(){
        float base = exp(-vY*26.), body = exp(-vY*3.2)*(.5 + .5*step(.5, fract(vY*90. - uTime*.35)));
        float seg = .82 + .18*step(.5, fract(vA*uScan/9.));
        float a = (base*.95 + body*.055)*seg*uCurtain*uFront;
        if (a < .002) discard;
        gl_FragColor = vec4(vec3(.56,1.,.82)*a, 1.); }`,
  });
  return { mat, lineMat, lampMat, carMat, skyMat, curtainMat };
}
