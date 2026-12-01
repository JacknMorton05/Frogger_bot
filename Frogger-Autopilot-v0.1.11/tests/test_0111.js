'use strict';
const fs=require('fs'), vm=require('vm'), assert=require('assert'), path=require('path'), sharp=require('sharp');
const root=path.resolve(__dirname,'..');
let now=10000;
const ctx={performance:{now:()=>now},console};ctx.globalThis=ctx;vm.createContext(ctx);
for(const f of ['vision.js','strategy.js','route.js'])vm.runInContext(fs.readFileSync(path.join(root,f),'utf8'),ctx);
const b={left:0,right:895,width:896,cell:64,rowStep:64,xCenters:Array.from({length:13},(_,i)=>64+64*i),yCenters:Array.from({length:13},(_,i)=>100+i*64)};
const homes=()=>[0,3,6,9,12].map((col,index)=>({index,col,x:b.xCenters[col],empty:true,occupied:false,crocodile:false}));
const platform=(left,right,v,kind='log')=>({left,right,width:right-left,center:(left+right)/2,kind,safe:true,stability:12,velocity:v,matched:true});
const lane=(row,objects,v)=>({row,type:'river',objects,flowVelocity:v,samples:40});
const scene=(row,x,river,hh=homes())=>({board:b,frog:{row,x,y:b.yCenters[row],col:Math.round((x-b.xCenters[0])/b.cell),confidence:.95},confidence:.99,homes:hh,lanes:river});
let checks=0;
function check(name,fn){fn();checks++;console.log('PASS',name)}
check('strict home approach refuses an early hop',()=>{
 const l=[lane(1,[platform(-100,950,90)],90)]; const h=homes();const x=h[3].x;
 const close=ctx.FrogRoute.choose(scene(1,x-7,l,h),{});
 assert.equal(close?.key,'ArrowUp');assert.equal(close?.targetHome,4);
 const early=ctx.FrogRoute.choose(scene(1,x-33,l,h),{});
 assert.notEqual(early?.key,'ArrowUp');
});
check('goal selector considers bonus fly an available home',()=>{
 const h=homes();h[0].bonusFly=true;
 const l=[lane(1,[platform(-100,950,90)],90)];
 const d=ctx.FrogRoute.choose(scene(1,h[0].x-4,l,h),{});
 assert.equal(d?.key,'ArrowUp');assert.equal(d?.targetHome,1);
});
check('edge emergency never chooses waiting on log',()=>{
 const l=[lane(3,[platform(440,1020,150)],150),lane(2,[platform(200,900,-65,'turtle')],-65),lane(4,[platform(200,900,65)],65),lane(1,[platform(0,900,-55)],-55)];
 const d=ctx.FrogRoute.choose(scene(3,b.xCenters[11],l),{});
 assert.notEqual(d?.reason?.startsWith('Waiting with'),true);
 assert.notEqual(d?.key,null,'expected an escape where supported');
});
check('river route never invents wraparound',()=>{
 const l=[lane(3,[platform(720,1050,110)],110),lane(2,[platform(0,280,-75,'turtle')],-75)];
 const s=scene(3,b.xCenters[12],l);
 const d=ctx.FrogRoute.choose(s,{});
 assert(!d?.destination || (d.destination.x>=b.left && d.destination.x<=b.right));
});
check('left home chosen when centered above it',()=>{
 const l=[lane(1,[platform(-190,600,-50)],-50)];
 const d=ctx.FrogRoute.choose(scene(1,b.xCenters[0]+4,l),{});
 assert.equal(d?.key,'ArrowUp');assert.equal(d?.targetHome,1);
});
check('far-left home staging moves left before entering river',()=>{
 const l=[1,2,3,4,5].map(row=>lane(row,[platform(-50,950,row%2? -60:60,row===2||row===5?'turtle':'log')],row%2?-60:60));
 const start=ctx.FrogRoute.choose(scene(6,b.xCenters[8],l),{});
 assert.equal(start?.key,'ArrowLeft');assert.equal(start?.targetHome,1);
 const corner=ctx.FrogRoute.choose(scene(6,b.xCenters[0],l),{});
 assert.equal(corner?.key,'ArrowRight');
 const hh=homes();hh[0].empty=false;hh[0].occupied=true;
 const second=ctx.FrogRoute.choose(scene(6,b.xCenters[9],l,hh),{});
 assert.equal(second?.key,'ArrowLeft');assert.equal(second?.targetHome,2);
});
check('untracked platform not invented as destination',()=>{
 const l=[lane(3,[platform(200,700,90)],90),lane(2,[{...platform(200,700,-90,'turtle'),stability:1}],-90)];
 const d=ctx.FrogRoute.choose(scene(3,b.xCenters[6],l),{});
 assert.notEqual(d?.key,'ArrowUp');
});
async function replay(){
 const files=['gameplay.png','name-entry.png','name-entry-later.png','title.png','title-later.png'];
 for(const f of files){
  const {data,info}=await sharp(path.join(root,'tests','fixtures',f)).ensureAlpha().raw().toBuffer({resolveWithObject:true});
  const v=ctx.FrogVision.analyze({data,width:info.width,height:info.height},{});
  if(v.frog?.row>=1&&v.frog.row<=6){const d=ctx.FrogStrategy.chooseMove(v,{});assert('key' in d,f);}
  now+=100;
 }
 console.log('PASS recorded gameplay and restart screen fixtures');checks++;
 const samples=2000;let ms=0,decisions=0,unsafe=0;
 for(let i=0;i<samples;i++){
  const rnd = ()=>Math.random();
  const row=1+Math.floor(rnd()*6);const col=1+Math.floor(rnd()*11);
  const x=b.xCenters[col];const flow=[-95,65,120,-75,-80][Math.min(4,row-1)] || 0;
  const ar=[];
  for(let r=1;r<=5;r++){
   const v=[-95,65,120,-75,-80][r-1];
   // Filled full-interval platforms deliberately stress the beam search.
   ar.push(lane(r,[platform(-250,1150,v,r===2||r===5?'turtle':'log')],v));
  }
  const v=scene(row,x,ar);const t=performance.now();
  const d=ctx.FrogStrategy.chooseMove(v,{targetHomeIndex:0});ms+=performance.now()-t;decisions++;
  if(d?.destination&&(d.destination.x<b.left||d.destination.x>b.right))unsafe++;
 }
 assert.equal(unsafe,0);
 console.log('PASS',samples,'synthetic high-frequency states; mean CPU ms/decision',(ms/decisions).toFixed(3));checks++;
}
replay().then(()=>console.log('TOTAL',checks,'checks passed')).catch(e=>{console.error(e.stack);process.exitCode=1});
