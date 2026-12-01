'use strict';
const fs=require('fs'),vm=require('vm'),path=require('path'),assert=require('assert');
let timestamp=25000,focus=true,clicks=[];
const C={Date:{now:()=>timestamp},URL,crypto:{randomUUID:()=> 'test'},console,
chrome:{runtime:{getURL:p=>'chrome-extension://test/'+p,onMessage:{addListener(){}}},
 debugger:{onDetach:{addListener(){}},detach:async()=>{},sendCommand:async(_target,name,opts)=>{
  if(name==='Runtime.evaluate')return {result:{value:{focused:focus,width:1920,height:1080}}};
  if(name==='Input.dispatchMouseEvent')clicks.push({name,type:opts.type,x:opts.x,y:opts.y});
  return {};
 }},
 tabs:{get:async()=>({id:1,windowId:2,active:true,url:'https://happyhopper.org/'}),onUpdated:{addListener(){}},onRemoved:{addListener(){}},onActivated:{addListener(){}}},
 windows:{get:async()=>({focused:focus}),onFocusChanged:{addListener(){}}},
 offscreen:{closeDocument:async()=>{}}},
setTimeout:(fn)=>setTimeout(fn,1),clearTimeout,clearInterval,setInterval:()=>1};
vm.createContext(C);vm.runInContext(fs.readFileSync(path.join(__dirname,'..','background.js'),'utf8'),C);
const s={id:'test',ready:true,cancelled:false,windowId:2,tabId:1,lastFrameAt:timestamp,lastSequence:1,lastMoveAt:0,lastClickAt:0,clicksSent:0,clicksRejected:0};
C.__sess=s;vm.runInContext('session=__sess',C);
async function click(reason,sequence,x,y){s.lastSequence=sequence;s.lastFrameAt=timestamp;return C.sendInput(s,{type:'GAME_CLICK_REQUEST',reason,sequence,x,y,frameWidth:960,frameHeight:540});}
(async()=>{
 let r=await click('name-entry-ok',1,680,272);assert(r.ok,JSON.stringify(r));
 assert.equal(clicks.length,3);assert.deepEqual([clicks[1].x,clicks[1].y],[1360,544]);
 timestamp+=1200;r=await click('play-again',2,478,308);assert.equal(r.ok,false);assert(r.retry);assert.equal(clicks.length,3);
 timestamp+=100;r=await click('play-again',3,478,308);assert(r.ok,JSON.stringify(r));
 assert.equal(clicks.length,6);assert.deepEqual([clicks[4].x,clicks[4].y],[956,616]);
 timestamp+=1300;focus=false;r=await click('play-again',4,478,308);assert(!r.ok);assert.equal(clicks.length,6);
 focus=true;timestamp+=1300;r=await click('unapproved-action',5,500,300);assert(!r.ok);assert.equal(clicks.length,6);
 console.log('PASS gameover OK -> title PLAY, scaled coordinates, gated retries, focus and action safety');
})().catch(e=>{console.error(e);process.exitCode=1});
