const fs=require('fs'),vm=require('vm'),assert=require('assert'),path=require('path');
const here=path.resolve(__dirname,'..');const oldRoot=path.resolve(here,'../Frogger-Autopilot-v0.1.8');
const base=fs.readFileSync(path.join(__dirname,'fixtures/river_reference_960x540.rgba'));const w=960,h=540;
let now=1000;
function setup(version){const g={performance:{now:()=>now}};g.globalThis=g;vm.createContext(g);vm.runInContext(fs.readFileSync(path.join(version==='0.1.9'?here:oldRoot,'vision.js'),'utf8'),g);return {g,state:{},velocity:[],flow:[]};}
const hasOld=fs.existsSync(oldRoot);const old=hasOld?setup('0.1.8'):null,next=setup('0.1.9');
for(let frame=0;frame<36;frame++){
 const shift=Math.floor(frame*0.5); // 0,0,1,1,... pixels; 30px/s at 60fps
 const pix=Uint8ClampedArray.from(base);
 for(let y=101;y<=126;y++)for(let x=255;x<=705;x++){
   const srcX=255+((x-255-shift)%451+451)%451;
   const a=(y*w+x)*4,b=(y*w+srcX)*4;
   for(let i=0;i<4;i++)pix[a+i]=base[b+i];
 }
 now=1000+frame*16.6667;
 for(const scenario of [old,next].filter(Boolean)){
  const v=scenario.g.FrogVision.analyze({data:pix,width:w,height:h},scenario.state);
  const lane=v.lanes.find(l=>l.row===1);const obj=lane.objects.find(o=>o.kind==='log' && o.width>80 && o.center>350 && o.center<500);
  scenario.velocity.push(obj?.velocity??0);scenario.flow.push(lane.flowVelocity);
 }
}
const stats=s=>({nearZero:s.velocity.slice(10).filter(x=>Math.abs(x)<18).length,tracked:s.velocity.slice(10).length,mean:Math.round(s.velocity.slice(10).reduce((a,b)=>a+b,0)/s.velocity.slice(10).length),flow:Math.round(s.flow.at(-1))});
console.log('Baseline',old?stats(old):'not installed','New',stats(next));
if(old)assert(stats(next).nearZero<stats(old).nearZero,'new motion averaging should reduce zero-velocity frames');
assert(stats(next).nearZero<=2,'high-speed motion tracking should not constantly report zero');
assert(Math.abs(stats(next).mean-30)<18,'new smoothed velocity should estimate 30px/s within tolerance');
console.log('PASS alternating pixel motion 60Hz test');
