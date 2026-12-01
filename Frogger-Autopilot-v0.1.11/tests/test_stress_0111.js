'use strict';
const path=require('path'),fs=require('fs'),vm=require('vm'),assert=require('assert');
let seed=31911;
const rand=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)/4294967296};
const c={console,performance:{now:()=>13000}};c.globalThis=c;vm.createContext(c);
for(const f of ['strategy.js','route.js'])vm.runInContext(fs.readFileSync(path.join(__dirname,'..',f),'utf8'),c);
const b={left:0,right:895,width:896,cell:64,rowStep:64,xCenters:Array.from({length:13},(_,i)=>64+i*64),yCenters:Array.from({length:13},(_,i)=>100+i*64)};
const homes=()=>[0,3,6,9,12].map((col,index)=>({index,col,x:b.xCenters[col],empty:rand()>.26,occupied:false,crocodile:false}));
function lane(row){let v=[-90,84,115,75,-78][row-1];const objects=[];
 for(let i=0;i<1+Math.floor(rand()*3);i++){let left=Math.round(rand()*780-100),right=left+64*(1.8+rand()*3.5);
 objects.push({kind:(row===2||row===5)?'turtle':'log',left,right,center:(left+right)/2,width:right-left,velocity:v*(.87+rand()*.26),stability:rand()>.15?8:1,safe:true});}
 return {row,type:'river',flowVelocity:v,objects,samples:20};}
function run(){let count=0,proposed=0,unsafe=0,edgeMoves=0,unsafeHome=0,exceptions=0,medianLeft=0;
 const start=performance.now();
 for(let i=0;i<10000;i++){
  const row=1+Math.floor(rand()*6),col=Math.floor(rand()*13),x=b.xCenters[col]+(rand()-.5)*13;
  const lanes=[1,2,3,4,5].map(lane);const homeList=homes();if(!homeList.some(h=>h.empty))homeList[0].empty=true;
  const v={board:b,frog:{row,col,x,confidence:.98,y:b.yCenters[row]},homes:homeList,confidence:.98,lanes};
  let d;
  try{d=c.FrogStrategy.chooseMove(v,{targetHomeIndex:0});}catch(e){exceptions++;continue;}
  count++;
  if(d?.key){
   proposed++;
   if(row===6&&d.key==='ArrowLeft'&&col>4&&homeList[0].empty)medianLeft++;
   if(d.reason?.includes('Emergency'))edgeMoves++;
  }
  if(d?.destination){
   const dest=d.destination;
   if(dest.x<b.left || dest.x>b.right || dest.row<0 || dest.row>6) unsafe++;
   if(dest.row===0 && !homeList.some(h=>h.empty&&!h.crocodile&&Math.abs(h.x-dest.x)<=b.cell*.30))unsafeHome++;
   if(dest.row>=1&&dest.row<=5){
    const t=dest.row===0?0.12:0.19;
    const supported=c.FrogRoute.safeState(v,dest.row,dest.x,t,{emergency:true,current:false});
    // In rare ambiguous current-platform cases the route may accept a
    // root-relative fragment. The reported destination must never be water.
    if(!supported)unsafe++;
   }
  }
 }
 console.log(JSON.stringify({count,proposed,unsafe,unsafeHome,edgeMoves,exceptions,medianLeft,timeSeconds:((performance.now()-start)/1000).toFixed(2)},null,2));
 assert.equal(unsafe,0);assert.equal(unsafeHome,0);assert.equal(exceptions,0);
}
run();
