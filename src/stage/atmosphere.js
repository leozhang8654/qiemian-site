// 城市、玻璃和夜空共用同一处云隙。uDome 随扫描减至零，让夜景退回纯数据空间。
export const AIR = /* glsl */ `
float silver(vec3 d){
  vec3 q = d - vec3(-.788,.055,.613);
  return exp(-dot(q,q)*24.);
}
vec3 skyCol(vec3 d){
  float y = max(d.y,0.);
  vec3 base = mix(uSkyZen,uSkyHor+uSkyGlow*exp(-y*12.),exp(-y*5.5));
  return base + uDome*silver(d)*uSkyGlow*1.35;
}
vec3 fogCol(vec3 d){
  return mix(uFogC,skyCol(vec3(d.x,0.,d.z)),exp(-abs(d.y)*5.5));
}
// 两种尺度的高度雾，解析计算眼点到表面的平均密度，避免沿光线步进。
float density(float y,float dy,float b){
  return abs(dy)>.5 ? (exp(-b*y)-exp(-b*(y+dy)))/(b*dy) : exp(-b*y);
}
vec3 applyFog(vec3 col, vec3 wp, vec3 scatter){
  vec3 v=wp-cameraPosition;
  float dist=max(.001,length(v));
  vec3 d=v/dist;
  float air=density(cameraPosition.y,v.y,uFogH);
  float mist=density(cameraPosition.y,v.y,.011);
  float farK=max(dist-mix(2400.,2850.,uDome),0.);
  float tau=dist*uFogD*(air+uDome*mist*1.6)+farK*mix(.0007,.00024,uDome);
  float glow=1.-exp(-tau);
  float low=exp(-max(wp.y,0.)/96.);
  float core=exp(-length(wp.xz-uOrigin)/1450.);
  vec3 fill=vec3(.032,.032,.024)*uDome*low*core;
  // 地平线的光主要在远处积累，近处保留剪影。低处有一层被城市反照的薄雾。
  vec3 haze=mix(uFogC,fogCol(d),smoothstep(900.,5400.,dist));
  // 楼顶以下的雾向暗部过渡，随视线角度平滑消隐，不在地平线上画横线。
  haze*=1.-uDome*.28*smoothstep(.01,.13,-d.y);
  haze+=uDome*uSkyGlow*silver(d)*(.16+mist)*smoothstep(1150.,2900.,dist)*(1.-smoothstep(3100.,5300.,dist));
  return mix(col,haze+fill+scatter*low,glow);
}
`;

// 按世界坐标求视线与三圈远城的交点。地面和天空使用同一投影，越过地平线时不会切断楼顶。
export const HORIZON = /* glsl */ `
vec3 farCity(vec3 col,vec3 d,float limit){
  if (uDome<.001 || d.y>.18 || d.y<-.38 || limit<uRmax-2000.) return col;
  vec2 ray=normalize(d.xz);
  float b=dot(ray,cameraPosition.xz);
  for(int i=0;i<3;i++){
    float radius=uRmax+(i==0 ? 3800. : i==1 ? 1530. : 210.);
    float t=sqrt(max(0.,radius*radius-dot(cameraPosition.xz,cameraPosition.xz)+b*b))-b;
    if(t>limit) continue;
    float y=cameraPosition.y+d.y*t/length(d.xz);
    if(y>520. || y<0.) continue;
    vec2 p=cameraPosition.xz+t*ray;
    float a=atan(p.y,p.x)*float(i==0 ? 920 : i==1 ? 530 : 355)*.15915494;
    float id=floor(a), x=fract(a), seed=h11(id+radius);
    float mass=vn2(vec2(id*.113,3.5+float(i)*4.));
    float h=45.+(90.+376.*mass*mass)*(.19+.81*seed);
    float inset=abs(x-.5);
    h*=1.-.13*step(.31,inset);
    if (y>h || inset>.36+.125*h11(id+9.)) continue;
    float base=smoothstep(0.,90.,y);
    float face=step(.57,x)*.14;
    float windows=step(.87,h21(vec2(floor(x*7.)+id*7.,floor(y/7.))));
    vec3 lit=col*(.31+face+.09*(1.-base)) + vec3(.006,.013,.015);
    lit+=vec3(.019,.026,.020)*windows*seed*uLights;
    col=mix(col,lit,base*uDome*(i==0 ? .13 : i==1 ? .16 : .18)*(1.-smoothstep(350.,810.,cameraPosition.y)));
  }
  return col;
}
`;

export const CLOUDS = /* glsl */ `
float clouds(vec2 p){
  mat2 turn=mat2(1.76,1.13,-1.13,1.76);
  float v=0.,amp=.52;
  for(int i=0;i<6;i++){
    v+=amp*vn2(p);
    amp*=.493;
    p=turn*p+11.;
  }
  return v;
}
vec3 vault(vec3 d){
  vec3 c=d.y>0.?skyCol(d):fogCol(d);
  if(uDome<.001 || d.y<-.025) return c;
  // 层云横过月光，近云底更暗。分两层投影，沿镜头运动有缓慢视差。
  vec2 p=d.xz/(max(d.y,0.)+.117);
  vec2 q=cameraPosition.xz*.00029;
  float upper=clouds(p*.84+q+5.9);
  float lower=clouds(p*1.46+q*1.8+upper*.83);
  float gap=smoothstep(.21,.76,upper*.59+lower*.41);
  float k=smoothstep(.002,.105,d.y)*uDome;
  vec3 light=uSkyGlow*(.16+silver(d)*1.86);
  float halo=pow(silver(d),3.);
  vec3 high=c*(.13+.48*gap)+light*pow(gap,2.6);
  // 云下薄霭在天光穿透处保留细小明暗起伏。
  float wisps=clouds(p*3.7+q*2.+lower*1.25);
  high*=.6+.84*wisps;
  vec3 breakLight=vec3(1.,1.13,.95)*uSkyGlow*halo*gap*1.46;
  return mix(c,high,k)+breakLight*uDome*smoothstep(.003,.07,d.y);
}
`;
