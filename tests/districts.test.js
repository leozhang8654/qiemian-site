import test from 'node:test';
import assert from 'node:assert/strict';
import { avenueAngle, avenueBend, envelope, placeLandmarks, fillScanDistrict } from '../src/stage/districts.js';
import { cityTrack } from '../src/stage/city-lod.js';
import { buildStreets, planStreets } from '../src/stage/streets.js';
import { GB, rng } from '../src/stage/citygeo.js';
import { landmarks } from '../src/stage/architecture.js';

test('中央大道的视廊低于两翼办公区，调整限高不改出窗镜头', () => {
  for (const r of [150, 310, 525, 800, 1100, 1330]) {
    const a=avenueAngle+avenueBend(r);
    assert.ok(envelope(r*Math.cos(a),r*Math.sin(a),2) < 81);
  }
  assert.ok(envelope(-19,208)>190);
  const normal=cityTrack(), raised=cityTrack(340);
  assert.deepEqual(normal.slice(0,3), raised.slice(0,3));
  assert.ok(raised.find(([t])=>t===.325)[1][1] > normal.find(([t])=>t===.325)[1][1]);
});

test('地标选址避开主楼、零碎地块和视廊，保留限高和真实地块方向', () => {
  const parcel={x:-14,z:207,w:35,d:56,h:88,ang:0};
  const jobs=[{...parcel,hero:true},{...parcel,minor:true},{...parcel,x:680,z:-510},parcel];
  assert.deepEqual(placeLandmarks(jobs,207,1),[parcel]);
  assert.equal(parcel.h,207);
  assert.equal(parcel.type,'fold');
  assert.equal(parcel.w,56);
  assert.equal(parcel.ang,Math.PI/2);
});

test('新地标在三档细节下都有轮廓边与窗格采样，全部顶点有限', () => {
  for(const type of ['fold','atrium','terrace']) for(const lod of [0,1,2]) {
    let lines=0,points=0;
    const g=new GB();
    const ctx={lod,R:rng(123),roof:1,lines:{seg:()=>lines++},parts:{dens:1,add:()=>points++}};
    assert.equal(landmarks[type](g,ctx,56,36,229),229);
    assert.ok(lines>0 && points>0 && g.P.subarray(0,g.vc*3).every(Number.isFinite));
  }
});

test('高架与道路共用中心线，桥墩位于分隔带，车流关闭后仍保留桥面', () => {
  const [,,road]=planStreets({rings:[96,360,3440],ringR:i=>[96,360][i],
    radials:[{from:0,w:46}],radA:(_,r)=>avenueAngle+avenueBend(r),RMAX:3400});
  assert.ok(road.island>5.7 && road.edge<road.w/2);
  for(const traffic of [0,1]) {
    const g=buildStreets([road],1,false,traffic);
    const types=new Set();
    for(let k=0;k<g.vc;k++) {
      const kind=g.A[k*4+3]; types.add(kind);
      if(kind===47 || kind===48) assert.ok(g.U[k*2+1]>0);
    }
    assert.ok(types.has(47) && types.has(49));
    assert.equal(types.has(48),!!traffic);
  }
});

test('只补建扫描镜头中的两块地，保留原楼编号和道路退距', () => {
  const blocks=[], jobs=[{id:1}];
  for (const [cx,cz,target] of [[-626,874,true],[-491,2298,true],[687,1527,false]]) {
    const inside=(x,z,pad)=>Math.hypot(x-cx,z-cz)+pad<190;
    const start=jobs.length;
    assert.equal(fillScanDistrict({cx,cz,inside,ang:.41},blocks,jobs,55,rng(15)),target);
    assert.equal(jobs.length>start,target);
    for (const j of jobs.slice(start)) {
      assert.ok(j.h<=55 && inside(j.x,j.z,3));
      for (const u of [-j.w/2,j.w/2]) for (const v of [-j.d/2,j.d/2]) {
        const c=Math.cos(j.ang), s=Math.sin(j.ang);
        assert.ok(inside(j.x+u*c-v*s,j.z+u*s+v*c,3));
      }
    }
  }
  jobs.forEach((j,i)=>assert.equal(j.id,i+1));
});
