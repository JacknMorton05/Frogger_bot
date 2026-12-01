'use strict';
const fs=require('fs'),vm=require('vm'),path=require('path'),assert=require('assert'),sharp=require('sharp');
const pathOld=path.resolve(__dirname,'..','..','Frogger-Autopilot-v0.1.10');
const pathNew=path.resolve(__dirname,'..');
let clock=30000;
function load(folder,ext){const ctx={performance:{now:()=>clock},console};ctx.globalThis=ctx;vm.createContext(ctx);for(const f of ext)vm.runInContext(fs.readFileSync(path.join(folder,f),'utf8'),ctx);return ctx;}
const old=load(pathOld,['vision.js','strategy.js']);
const newer=load(pathNew,['vision.js','strategy.js','route.js']);
(async()=>{
 let total=0, found=0, rivers=0, oldEdgeWait=0,newEdgeWait=0, oldUnbounded=0,newUnbounded=0,newProposals=0,newClicks=0, runtime=0;
 const summaries=[];
 for(const name of ['a','kinda','fall']){
  const dir=path.resolve('/mnt/data/frogger_0111_replay',name);
  const files=fs.readdirSync(dir).filter(f=>f.endsWith('.jpg')).sort();
  const state={};let foundLocal=0,oldWaitLocal=0,newWaitLocal=0,riversLocal=0;
  for(const f of files){
   const {data,info}=await sharp(path.join(dir,f)).ensureAlpha().raw().toBuffer({resolveWithObject:true});
   const v=newer.FrogVision.analyze({data,width:info.width,height:info.height},state);
   total++;clock+=500;
   if(v.frog) {found++;foundLocal++;}
   if(v.frog && v.frog.row >=1 && v.frog.row<=6){
    rivers++;riversLocal++;
    const t=performance.now();
    const d=newer.FrogStrategy.chooseMove(v,{targetHomeIndex:0});
    runtime+=performance.now()-t;
    const od=old.FrogStrategy.chooseMove(v,{targetHomeIndex:0});
    const B=v.board;const frog=v.frog;
    if(frog.row>=1 && frog.row<=5){
     const lane=v.lanes.find(l=>l.row===frog.row);
     const flow=lane?.flowVelocity||0;
     const edgeX=flow>0?B.right-B.cell*.55:B.left+B.cell*.55;
     const seconds=flow ? (edgeX-frog.x)/flow : Infinity;
     if(seconds>0&&seconds<1.1){
      if(!od.key)oldEdgeWait++,oldWaitLocal++;
      if(!d.key){
        newEdgeWait++,newWaitLocal++;

      }
     }
    }
    if(d.key)newProposals++;
    if(d.destination && (d.destination.x<B.left||d.destination.x>B.right))newUnbounded++;
    if(od.destination&&(od.destination.x<B.left||od.destination.x>B.right))oldUnbounded++;
    assert(d && typeof d.confidence ==='number');
   }
   if(v.screen?.action)newClicks++;
  }
  summaries.push({clip:name,frames:files.length,frogDetected:foundLocal,riverOrMedian:riversLocal,oldEdgeWait:oldWaitLocal,newEdgeWait:newWaitLocal});
 }
 console.log(JSON.stringify({total,found,rivers,newProposals,oldEdgeWait,newEdgeWait,newUnbounded,oldUnbounded,screenDetections:newClicks,meanPlannerMs:runtime/rivers,summaries},null,2));
 assert(newUnbounded===0);
})().catch(e=>{console.error(e.stack);process.exitCode=1});
