// 「家」和六种市中心建筑。所有尺寸为米，沿同一栋楼的局部坐标构造。
// 受力构件、檐口、检修层独立建模，主体仍经 tier 取样，和相邻建筑共用扫描波与点云。
import { MAT, edges, shp, style, tier } from './citygeo.js';

// 挑檐或楼板：沿边做内收的下口、外侧面、向内收的上口。上口不越过墙面。
function cornice(g, pts, y, height, out, mat = MAT.METAL) {
  const lip = shp.inset(pts, -out);
  for (let i = 0; i < pts.length; i++) {
    const j = (i + 1) % pts.length;
    const a = pts[i], b = pts[j], c = lip[i], d = lip[j];
    const n = [b[1] - a[1], a[0] - b[0]];
    const p = [c[0], y + height * 0.36, c[1]], q = [d[0], y + height * 0.36, d[1]];
    const u = [c[0], y + height, c[1]], v = [d[0], y + height, d[1]];
    g.quad([a[0], y, a[1]], [b[0], y, b[1]], q, p, [0,-1,0], MAT.PANEL, 2, [0.36,0.36,0.72,0.72]);
    g.quad(p, q, v, u, [n[0],0,n[1]], mat, 2);
    g.quad(u, v, [b[0], y + height, b[1]], [a[0], y + height, a[1]], [0,1,0], MAT.METAL, 2);
  }
}

// 一列有折脊的鳍片。檐口较深的位置用斜截面，逆光时轮廓仍保留两面材质。
function reeds(g, edge, y0, y1, count, width, depth, mat, grouped = false) {
  const { A, L, t, n } = edge;
  for (let i = 0; i < count; i++) {
    const u = count === 1 ? L / 2 : width / 2 + (L - width) * i / (count - 1);
    const d = depth * (grouped && i % 3 ? 0.46 : 1);
    const at = (l, k) => [A[0] + t[0] * (u + l) + n[0] * k, A[1] + t[1] * (u + l) + n[1] * k];
    const a = at(-width * 0.5, -0.06), b = at(0, d), c = at(width * 0.5, -0.06);
    g.wall(a, b, y0, y1, n, 0, mat, 1, 0.64, 1);
    g.wall(b, c, y0, y1, n, 0, mat===MAT.FLUTE ? MAT.FLUTE : MAT.METAL, 1, 0.65, 1);
    g.poly([a,b,c], y1, true, MAT.METAL, 2);
  }
}

function rail(g, pts, y) {
  for (const { A, B, t, n, L } of edges(pts)) {
    g.wall(A, B, y + 1.02, y + 1.08, n, 0, MAT.METAL, 3);
    g.wall(A, B, y + 0.21, y + 0.24, n, 0, MAT.PANEL, 3);
    const nb = Math.ceil(L / 1.7);
    for (let i = 0; i < nb; i++) {
      const x = i * L / nb;
      g.box(A[0] + t[0] * x, y, A[1] + t[1] * x, 0.045, 1.04, 0.045, MAT.METAL, 3);
    }
  }
}

export function buildHome(g, ctx, home) {
  const { floorY: h, w, d } = home;
  const plinth = shp.cham(78, 72, 8);
  tier(g, ctx, plinth, 0, 26, style('grid', { clad: MAT.STONE }), { base: { h: 9 } });
  cornice(g, plinth, 24.8, 1.2, 1.6, MAT.STONE);

  // 五层退台。长边是成束的遮阳片和落地幕墙，斜角是贯通的石肋。
  let y = 26;
  for (const [width, depth, end] of [[65,60,0.3],[61,55,0.5],[53,46,0.68],[44,37,0.82],[32,28,0.92]]) {
    const top = end * h, outline = shp.cham(width, depth, depth * 0.16);
    const shaft = style('curtain', { bay: 1.65, fh: 3.9, pw: 0.18, bh: 0.46 });
    tier(g, ctx, outline, y, top - 2.4, shaft, { parapet: 0 });
    tier(g, { ...ctx, lod: 1 }, shp.inset(outline, 0.54), top - 2.4, top, style('louver'), { parapet: 0 });
    const faces = edges(outline);
    faces.forEach((e, i) => {
      const corner = i % 2;
      const num = corner ? 3 : 1 + 3 * Math.max(2, Math.round(e.L / 6));
      reeds(g, e, y, top + (corner ? 1.4 : 0.2), num, corner ? 1.26 : 0.34, corner ? 1.74 : 0.78, corner ? MAT.FLUTE : MAT.STONE, !corner);
    });
    for (const e of faces) {
      if (e.L>12) g.wall(e.A,e.B,top-2.25,top-1.74,e.n,-.46,MAT.SOFFIT,2);
    }
    // 两两成束的巨柱向上穿过避难层。内侧石材在每个退台处接住向上的洗墙光。
    for(const {A,t,n,L} of faces) {
      if(L<12) continue;
      for(const side of [-1,1]) {
        const u=L*(.5+side*.28);
        const at=k=>[A[0]+(u+k)*t[0],A[1]+(u+k)*t[1]];
        const a=at(-1.22), b=at(1.22);
        g.wall(a,b,y,top+1.6,n,1.14,MAT.DARK,1);
        g.wall(at(-.64),at(.64),y,top+.83,n,1.16,MAT.FLUTE,1,.32,1.);
        for(const v of [a,b]) {
          const q=[v[0]+n[0]*1.16,v[1]+n[1]*1.16];
          g.wall(v,q,y,top+1.6,t,0,MAT.METAL,1);
        }
      }
    }
    cornice(g, outline, top - 2.65, 0.38, 0.56);
    cornice(g, outline, top - 0.56, 0.56, 0.64, MAT.STONE);
    rail(g, shp.inset(outline, 0.82), top);
    y = top;
  }

  // 顶层三面是玻璃，下层继续同样的细分关系。逐层退入的柱廊让房间在城市里有真实的支承。
  const loft = shp.cham(19.8, 16.8, 2.2);
  tier(g, ctx, loft, y, h - 8.4, style('curtain', { bay: 1.46, bh: 0.5, pd: 0.46 }), { parapet: 0 });
  for (const [i, e] of edges(loft).entries()) {
    reeds(g, e, y, h - 7.95, i % 2 ? 3 : 4, 0.33, 0.48, MAT.STONE);
  }
  cornice(g, loft, h - 8.9, 0.5, 0.42);
  rail(g, shp.inset(loft, 0.56), h - 8.4);
  const neck = shp.rect(w - 0.6, d - 0.6);
  tier(g, ctx, neck, h - 8.4, h - 1.95, style('grid', { fh: 3.24, bay: 1.58, pw: 0.16, pd: 0.32, bd: 0.2, bh: 0.28, clad: MAT.METAL }), { parapet: 0 });
  tier(g, { ...ctx, lod: 1 }, neck, h - 1.95, h - 0.31, style('louver'), { parapet: 0 });
  for (const e of edges(neck)) {
    for (let i = 0; i < 6; i++) {
      const base = h - 1.93 + i * 0.25;
      g.wall(e.A, e.B, base, base + 0.095, e.n, 0.095, MAT.PANEL, 2);
    }
  }
  const apron = shp.rect(w + 0.24, d + 0.24);
  for (const e of edges(apron)) {
    reeds(g, e, h - 8.4, h - 0.38, Math.round(e.L / 1.63) + 1, 0.14, 0.095, MAT.STONE);
  }
  cornice(g, neck, h - 0.71, 0.445, 0.65, MAT.STONE);
  return h - 0.265;
}

// 双层挑空的交易所。两侧竖向核心筒承托上层的玻璃会议厅，屋顶有隐入轮廓的设备层。
function exchange(g, ctx, w, d, h) {
  const ph = 13, cut = Math.round(h * 0.66 / 4) * 4, deck = cut + 9;
  const sk = Math.min(w, d), l = sk * 0.145;
  const pad = shp.cham(w, d, 2);
  const tower = shp.cham(w * 0.81, d * 0.7, l * 0.62);
  const head = shp.cham(w * 0.87, d * 0.79, l * 0.81);
  const glass = style('curtain', { bay: 2.16, fh: 4.15 });
  tier(g, ctx, pad, 0, ph, style('grid'), { base: { h: 6 } });
  tier(g, ctx, tower, ph, cut, glass, { parapet: 0.8 });
  tier(g, ctx, shp.rect(w * 0.44, d * 0.50), cut, deck, style('ribbon'), { noRoof: true });
  tier(g, ctx, head, deck, h, style('fins', { bay: 1.65 }), { under: true, parapet: 1.2 });
  for (const s of [-1,1]) {
    const core = shp.rect(w * 0.11, d * 0.45, s * w * 0.44, -d * 0.075);
    tier(g, { ...ctx, lod: 1 }, core, ph, h - 3, style('punched'), { parapet: 0.4 });
  }
  if (ctx.lod <= 1) {
    for (const e of edges(tower)) {
      if (e.L < 9) continue;
      const n = 1 + Math.max(2, Math.round(e.L / 8));
      reeds(g, e, ph, deck, n, 0.72, 1.08, MAT.STONE);
    }
    cornice(g, head, deck, 0.91, 0.86);
    cornice(g, tower, cut - 1.5, 1.24, 0.74, MAT.STONE);
  }
  return h;
}

// 高处掠过的住宅。短边为疏散楼梯间，长边的穿孔屏后留出风机维护通道。
function serviceDeck(g, side, y, density) {
  const [[a,b],[u],[,v]] = side;
  const w = u-a, d = v-b, cx = (a+u)/2, cz = (b+v)/2;
  cornice(g,side,y+.84,.18,.13,MAT.STONE);
  if (density <= 0 || w < 15 || d < 7) return;
  const sign = g.seed < .5 ? 1 : -1;
  const x = cx - sign*w*.29, z = cz + d*.1;
  g.box(x,y,z,4.1,2.74,3.85,MAT.CONC,2);
  g.box(x,y+2.74,z,4.5,.17,4.21,MAT.METAL,2);
  g.box(x-.82,y,z-1.94,1.18,2.12,.06,MAT.DARK,3);
  for (let i=0; i<9; i++) g.box(x+.74,y+.54+i*.21,z-2,1.28,.064,.2,MAT.METAL,3);
  const n = Math.min(6,Math.max(1,Math.floor(w*.17*density)), Math.floor(w*.43/2.2));
  const rz = cz-d*.18;
  g.box(cx+sign*w*.075,y,rz,w*.53,.47,1.8,MAT.CONC,2);
  for (let i=0; i<n; i++) {
    const mx = cx + sign*w*.075 + (i-(n-1)/2)*2.2;
    g.box(mx,y+.47,rz,1.72,1.23,1.58,MAT.PANEL,3);
    g.cyl(mx,rz,y+1.7,y+1.99,.72,.64,16,MAT.METAL,3,1,false);
    g.poly(shp.move(shp.ngon(.625,16),mx,rz),y+1.96,true,MAT.VOID,3,.25);
    for (let s=-3; s<=3; s++) g.box(mx,y+2,rz+s*.17,2*Math.sqrt(.41-s*s*.0289),.025,.025,MAT.METAL,3);
  }
  g.box(cx+sign*w*.075,y,rz+1.41,w*.52,.49,.58,MAT.METAL,3);
  const sx = cx+sign*w*.075;
  for (let i=-2; i<=2; i++) g.box(sx+i*w*.135,y,rz-1.24,.105,2.37,.13,MAT.CONC,3);
  for (let i=0; i<10; i++) g.box(sx,y+.34+.22*i,rz-1.36,w*.55,.075,.31,MAT.METAL,3);
}

// 两排错开的住宅。有进退的飘窗、伸出玻璃面的深阳台，分区处留一层空中花园。
function loggia(g, ctx, w, d, h) {
  const ph = 10.6, shift = w * 0.11;
  const base = shp.rect(w, d);
  tier(g, ctx, base, 0, ph, style('grid', { bay: 4.1 }), { base: { h: 5 } });
  for (const s of [-1,1]) {
    const height = s < 0 ? h : h * (0.73 + 0.16 * ctx.R());
    const side = shp.rect(w * 0.70, d * 0.375, s * shift, s * d * 0.205);
    const pod = style('balcony', { bay: 3.8, fh: 3.22, pw: 0.88, out: 1.08 });
    tier(g, ctx, side, ph, height, pod, { parapet: 1.0 });
    if (ctx.lod === 0) serviceDeck(g,side,height,ctx.roof);
    if (ctx.lod < 2) {
      const e = edges(side)[s < 0 ? 0 : 2];
      const count = 2 + Math.round(e.L / 12);
      reeds(g, e, ph, height + 1.6, count, 0.53, 1.48, MAT.CONC);
      if (ctx.lod === 0) {
        const floors = Math.max(1, Math.round((height-ph)/pod.fh));
        const bays = Math.round(e.L/pod.bay);
        for (let j = Math.max(1,floors-12); j<floors; j++) {
          const y = ph+j*(height-ph)/floors;
          g.wall(e.A,e.B,y+1.11,y+1.17,e.n,1.01,MAT.METAL,3);
          g.wall(e.A,e.B,y+.25,y+.29,e.n,1.01,MAT.PANEL,3);
          for (let i = 0; i <= 2*bays; i++) {
            const x = i*e.L/(2*bays);
            const at = v => [e.A[0]+e.t[0]*v,e.A[1]+e.t[1]*v];
            g.wall(at(x-.028),at(x+.028),y+.11,y+1.13,e.n,1.01,MAT.METAL,3);
          }
        }
      }
      if (ctx.lod === 1) {
        const floors = Math.max(1, Math.round((height - ph) / pod.fh));
        for (let j = 2; j < floors; j += 2) {
          const y = ph + j * (height - ph) / floors;
          g.wall(e.A, e.B, y - 0.28, y + 0.24, e.n, 1.18, MAT.TILE, 1);
          g.brace(e.A, e.t, e.n, 0, y, e.L, y, 0.22, 0, 1.14, MAT.CONC, 1);
        }
      }
    }
  }
  const core = shp.rect(w * 0.24, d * 0.17);
  tier(g, ctx, core, ph, h - 1.2, style('punched'), { parapet: 0.8 });
  return h;
}

// 会展馆式的层叠弧角。冷弯玻璃围合公共层，内侧翼楼从第三次退台起变为办公楼。
function forum(g, ctx, w, d, h) {
  const f = ctx.R(), floors = [0, 0.17, 0.45, 0.78, 1];
  for (let k = 0; k < 4; k++) {
    const width = w * (0.99 - k * 0.144);
    const depth = d * (0.96 - k * 0.094), r = Math.min(width, depth) * 0.29;
    const x = (f < 0.5 ? 1 : -1) * w * k * 0.047;
    const outline = [[-width/2, -depth/2], [width/2 - r, -depth/2]];
    for (let j = 1; j <= 4; j++) {
      const angle = j * Math.PI / 8;
      outline.push([width/2 - r + r * Math.sin(angle), -depth/2 + r - r * Math.cos(angle)]);
    }
    outline.push([width/2,depth/2],[-width/2+r,depth/2]);
    for (let j = 1; j <= 4; j++) {
      const angle = j * Math.PI / 8;
      outline.push([-width/2 + r - r * Math.sin(angle), depth/2 - r + r * Math.cos(angle)]);
    }
    const pts = shp.move(outline, x, d * k * 0.025);
    const y0 = floors[k] * h, y1 = floors[k + 1] * h;
    tier(g, ctx, pts, y0, y1, style(k < 2 ? 'ribbon' : 'curtain', { bay: 2.14 }), { parapet: 0.75, base: k ? null : { h: 6 } });
    if (ctx.lod === 0 || (ctx.lod === 1 && k !== 0)) cornice(g, pts, y1 - 1.12, 0.86, 0.95, MAT.TILE);
  }
  return h;
}



// 两片错高的办公翼在空中门厅相接。回折玻璃将天空分成两种亮度，
// 两翼之间的竖缝、连廊和退进去的设备间在扫描时仍各有自己的轮廓。
function fold(g,ctx,w,d,h) {
  const base = shp.cham(w,d,3), ph=18;
  tier(g,ctx,base,0,ph,style('grid',{bay:4}),{base:{h:8}});
  cornice(g,base,ph-1,1,1.35);
  for (const s of [-1,1]) {
    const cap = s>0 ? h : .83*h;
    const pane = shp.move(shp.cham(w*.422,d*.73,Math.min(w,d)*.085),s*w*.245,s*d*.09);
    tier(g,ctx,pane,ph,cap-6,style('curtain',{bay:2.3,fh:4.15}),{parapet:0});
    tier(g,ctx,shp.inset(pane,1),cap-6,cap,style('louver'),{parapet:0});
    if (ctx.lod===0 && ctx.roof>0) {
      const x=s*w*.245,z=s*d*.09;
      g.box(x,cap,z,w*.25,2.4,d*.36,MAT.DARK,2);
      for(const k of [-1,0,1]) {
        g.cyl(x,z+k*d*.112,cap+2.4,cap+3.3,1.48,1.32,10,MAT.METAL,3);
      }
      g.cyl(x-1,z,cap+2.4,cap+10,.23,.09,5,MAT.METAL,3);
    }
    if (ctx.lod<2) {
      for (const e of edges(pane)) {
        if(e.L<7) continue;
        reeds(g,e,ph,cap+1.2,1+Math.round(e.L/5.5),.68,1.02,MAT.PANEL);
        g.wall(e.A,e.B,cap-6.5,cap-5.8,e.n,.1,MAT.SOFFIT,2);
      }
      cornice(g,pane,cap-7,.48,.69);
      if (ctx.lod===0) rail(g,shp.inset(pane,1.35),cap);
    }
  }
  for (const y of [.32*h,.69*h]) {
    const span=shp.rect(w*.27,d*.46);
    tier(g,ctx,span,y,y+10,style('grid',{bay:2.5}),{under:true,parapet:0});
    cornice(g,span,y,.51,.48);
  }
  return h;
}
// 中庭大厦，两座梯井在顶层桁架下留出透空的门洞。天桥底部可看见玻璃大厅。
function atrium(g,ctx,w,d,h) {
  const podium=shp.cham(w,d,3), y0=h*.29, y1=h-34;
  tier(g,ctx,podium,0,y0,style('ribbon'),{base:{h:8}});
  for (const side of [-1,1]) {
    const leg=shp.move(shp.cham(.316*w,d*.86,2),side*.32*w,0);
    tier(g,ctx,leg,y0,y1,style('fins',{bay:2.05}),{parapet:0});
    for(const e of edges(leg)) {
      if(e.L<7) continue;
      reeds(g,e,y0,y1,1+Math.round(e.L/4.6),.58,.95,MAT.METAL);
      g.wall(e.A,e.B,y1-1.7,y1-.6,e.n,.25,MAT.SOFFIT,2);
    }
  }
  const bridge=shp.cham(.98*w,.93*d,2);
  tier(g,ctx,bridge,y1,h-5,style('curtain',{bay:2.4}),{under:true,parapet:0});
  tier(g,ctx,shp.inset(bridge,2.1),h-5,h,style('louver'),{parapet:0});
  for(const {A,t,n,L} of edges(bridge)) {
    const steps=Math.round(L/12);
    for(let i=0;i<steps;i++) {
      const a=L*i/steps,b=L*(i+1)/steps;
      g.brace(A,t,n,a,i%2? h-5:y1,b,i%2? y1:h-5,1.15,.05,.94,MAT.TILE,1);
    }
  }
  cornice(g,bridge,y1,.85,1.4);
  cornice(g,bridge,h-5,.62,1.1);
  return h;
}

// 幕墙塔楼的玻璃顶层从露台退进，百叶设备间再内收一层。
function terrace(g, ctx, w, d, h) {
  const base = shp.rect(w, d), shoulder = h * .87;
  const crown = shp.rect(w * .79, d * .75, 0, d * .055);
  tier(g, ctx, base, 0, shoulder, style('curtain'), { base: { h: 7 }, parapet: 1 });
  tier(g, ctx, crown, shoulder, h - 5, style('fins', { bay: 2.1 }), { parapet: 0 });
  tier(g, ctx, shp.rect(w * .52, d * .48), h - 5, h, style('louver'), { parapet: 0 });
  if (ctx.lod < 2) {
    cornice(g, base, shoulder - .6, .6, .68);
    cornice(g, crown, h - 5.6, .6, .52);
  }
  return h;
}

export const landmarks = { terrace, exchange, loggia, forum, fold, atrium };
