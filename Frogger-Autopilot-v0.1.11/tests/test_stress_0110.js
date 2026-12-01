'use strict';
const fs=require('fs'),vm=require('vm'),path=require('path'),assert=require('assert');
const root=path.resolve(__dirname,'..');let clock=0;
const context={performance:{now:()=>clock}};context.globalThis=context;vm.createContext(context);for(const f of ['vision.js','strategy.js'])vm.runInContext(fs.readFileSync(path.join(root,f),'utf8'),context);
let seed=1741550;function rand(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;}
let count=0,exceptions=0,proposed=0,unsafeDest=0,homeErrors=0,medianLeft=0,riverUp=0;
for(let k=0;k<25000;k++){
 clock+=30;const cell=52,b={left:100,right:827,width:728,cell,rowStep:52,xCenters:Array.from({length:13},(_,i)=>152+i*52),yCenters:Array.from({length:13},(_,i)=>80+i*52)};
 const row=1+Math.floor(rand()*12),col=Math.floor(rand()*13),x=b.xCenters[col]+(rand()-.5)*cell*.60;
 const homes=[0,3,6,9,12].map((c,index)=>({index,col:c,x:b.xCenters[c],empty:rand()>.25,occupied:false,crocodile:false}));homes.forEach(h=>h.occupied=!h.empty);
 const lanes=[];
 for(let r=1;r<=11;r++)if(r!==6){const isRiver=r<=5,sgn=r%2?-1:1,flow=sgn*(65+rand()*80),objects=[];
  for(let n=0;n<(isRiver?2:3);n++){
   let c=b.left+rand()*b.width, w=isRiver?120+rand()*150:30+rand()*80;
   objects.push({kind:isRiver?(rand()>.26?'log':'turtle'):'vehicle',center:c,left:c-w/2,right:c+w/2,width:w,velocity:flow*(.8+rand()*.4),stability:3+Math.floor(rand()*15),safe:true,matched:true});
  }
  lanes.push({row:r,type:isRiver?'river':'road',samples:10+Math.floor(rand()*30),flowVelocity:flow,objects});
 }
 const v={board:b,frog:{row,col,x,y:b.yCenters[row],confidence:.95},confidence:.97,homes,lanes};
 try {
  const d=context.FrogStrategy.chooseMove(v,{targetHomeIndex:null,now:clock});count++;
  if(d.key){proposed++;if(d.destination){const dest=d.destination;
   if(!Number.isFinite(dest.x)||dest.x<b.left+b.cell*.29-1||dest.x>b.right-b.cell*.29+1||dest.row<0||dest.row>12)unsafeDest++;
   if(dest.row===0 && !homes.some(h=>h.empty&&!h.crocodile&&Math.abs(h.x-dest.x)<b.cell*.35))homeErrors++;
  }
  if(row===6&&d.targetHome<=2)medianLeft++;
  if(row===3&&d.key==='ArrowUp')riverUp++;
  }
 } catch(err){exceptions++;if(exceptions===1)console.error('first exception',err)}
}
assert.equal(exceptions,0);assert.equal(unsafeDest,0);assert.equal(homeErrors,0);
assert(proposed>1000);
console.log('PASS synthetic 25,000 scenes',JSON.stringify({count,proposed,unsafeDest,homeErrors,exceptions,medianLeft,riverUp}));
