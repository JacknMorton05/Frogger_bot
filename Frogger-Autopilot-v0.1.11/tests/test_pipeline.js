'use strict';
const fs=require('fs'),vm=require('vm'),assert=require('assert'),path=require('path');
const root=path.resolve(__dirname,'..');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function testBackgroundCooldown(){
 let now=10000, pressed=[], focus=true;
 const mocks={
  crypto:{randomUUID:()=> 'x'}, Date:{now:()=>now}, URL,
  chrome:{
   runtime:{getURL:x=>'chrome-extension://test/'+x,onMessage:{addListener(){}}},
   debugger:{onDetach:{addListener(){}},sendCommand:async(_target,cmd,opts)=>{if(cmd==='Input.dispatchKeyEvent')pressed.push([now,opts.type,opts.key]);return {};},detach:async()=>{}},
   tabs:{onUpdated:{addListener(){}},onRemoved:{addListener(){}},onActivated:{addListener(){}},get:async()=>({id:1,windowId:2,active:true,url:'https://happyhopper.org/'})},
   windows:{onFocusChanged:{addListener(){}},get:async()=>({focused:focus})},
   offscreen:{closeDocument:async()=>{}},
  },setTimeout:(cb,ms)=>setTimeout(cb,1),clearTimeout,clearInterval,setInterval:()=>1,console
 };
 vm.createContext(mocks);vm.runInContext(fs.readFileSync(path.join(root,'background.js'),'utf8'),mocks);
 const session={id:'x',ready:true,cancelled:false,windowId:2,tabId:1,lastFrameAt:now,lastSequence:1,lastMoveAt:0};
 mocks.__sess=session;vm.runInContext('session=__sess',mocks);
 const call=()=>mocks.sendInput(session,{type:'MOVE_REQUEST',key:'ArrowUp',sequence:session.lastSequence});
 let res=await call();assert(res.ok,'initial hop accepted: '+JSON.stringify(res));assert.equal(pressed.length,2);
 now+=109;session.lastFrameAt=now;res=await call();assert(res.retry&&!res.ok,'cooldown blocks early repeat');assert.equal(pressed.length,2);
 now+=6;session.lastFrameAt=now;res=await call();assert(res.ok,'keyDown-to-keyDown 115ms passes');assert.equal(pressed.length,4);
 now+=116;session.lastFrameAt=now;focus=false;res=await call();assert(res.retry&&!res.ok,'focus loss blocks input');assert.equal(pressed.length,4);
 focus=true;now+=500;session.lastFrameAt=now-500;res=await call();assert(res.retry&&!res.ok,'stale-frame input blocked');assert.equal(pressed.length,4);
 session.lastFrameAt=now;session.lastSequence=5;res=await mocks.sendInput(session,{type:'MOVE_REQUEST',key:'ArrowUp',sequence:4});assert(res.retry&&!res.ok,'outdated sequence blocked');
 console.log('PASS background pacing, keydown/up, early-repeat rejection, focus and stale-frame safety');
}
async function testOffscreenPipeline(){
 let clock=1000,frogRow=12,commandCount=0,maxInflight=0,inflight=0,frameMessages=0,draws=0;
 const video={currentTime:0,videoWidth:960,videoHeight:540,readyState:4,play:async()=>{},requestVideoFrameCallback(cb){this.cb=cb;return 1;},cancelVideoFrameCallback(){}};
 const worker={width:0,height:0,getContext(){return {drawImage(){draws++},getImageData(){return {data:new Uint8ClampedArray(4),width:1,height:1}}}}};
 const track={muted:false,readyState:'live',addEventListener(){},stop(){this.readyState='ended'}};
 const listeners=[];
 const runtime={id:'test',onMessage:{addListener(cb){listeners.push(cb)}},sendMessage:async msg=>{
    if(msg.type==='VISION_UPDATE'){frameMessages++;await sleep(1);return {ok:true,ready:true};}
    if(msg.type==='MOVE_REQUEST'){inflight++;maxInflight=Math.max(maxInflight,inflight);commandCount++;await sleep(12);if(frogRow>6)frogRow--;inflight--;return {ok:true};}
    return {ok:true};
 }};
 const b={left:0,right:899,width:900,cell:64,rowStep:64,xCenters:Array.from({length:13},(_,i)=>64+i*64),yCenters:Array.from({length:13},(_,i)=>64+i*64)};
 const g={document:{getElementById:id=>id==='capture'?video:worker},navigator:{mediaDevices:{getUserMedia:async()=>({getVideoTracks:()=>[track],getTracks:()=>[track]})}},HTMLMediaElement:{HAVE_CURRENT_DATA:2},chrome:{runtime},performance:{now:()=>clock},setInterval:(cb)=>999,clearInterval(){},setTimeout,clearTimeout,console,Uint8ClampedArray};
 g.FrogVision={analyze:()=>({frog:{row:frogRow,col:6,x:450,y:64+frogRow*64,confidence:.99},board:b,homes:[0,3,6,9,12].map((col,index)=>({col,index,x:64+col*64,empty:true,occupied:false,crocodile:false})),lanes:[],confidence:.99})};
 g.FrogStrategy={chooseMove:vision=>({key:vision.frog.row>6?'ArrowUp':null,confidence:.99,destination:{row:vision.frog.row-1},reason:'simulated safe hop'})};
 vm.createContext(g);vm.runInContext(fs.readFileSync(path.join(root,'offscreen.js'),'utf8'),g);
 await g.startCapture('test-session','stream');
 for(let i=0;i<300;i++){
  clock+=29;video.currentTime+=0.029;g.sample(vm.runInContext('capture',g),'simulated callback');await sleep(1);
 }
 await sleep(40);
 const s=vm.runInContext('capture',g);assert(s.frameCount>200,'frame analysis continued under command');
 assert(frameMessages<s.frameCount,'analysis did not stall for input ACK');
 assert(maxInflight===1,'two commands concurrent');
 assert(commandCount===6,'unexpected number of confirmed hops: '+commandCount);
 assert(frogRow===6);assert.equal(s.outboundBusy,false);
 // Simulate a slow machine: 23 ms of CPU work causes automatic throttling.
 const baseAnalyze=g.FrogVision.analyze;
 g.FrogVision.analyze=()=>{clock+=23;return baseAnalyze();};
 clock+=100;video.currentTime+=0.04;g.sample(s,'slow-machine');
 assert.equal(s.targetSampleMs,42,'slow CPU should trigger 42ms frame pacing');
 g.stopCapture();console.log('PASS simulated 300 high-frequency frames; '+s.frameCount+' frames analyzed; '+frameMessages+' decisions sent; '+commandCount+' confirmed hops; '+maxInflight+' max concurrent inputs');
}
async function testVideoFallback() {
 const {performance}=require('perf_hooks');let updates=0;
 const video={currentTime:0,videoWidth:960,videoHeight:540,readyState:4,play:async()=>{},
   requestVideoFrameCallback(_cb){return 42;},cancelVideoFrameCallback(){}};
 const ctx={drawImage(){},getImageData(){return {data:new Uint8ClampedArray(4),width:1,height:1}}};
 const canvas={width:0,height:0,getContext:()=>ctx};
 const track={readyState:'live',muted:false,addEventListener(){},stop(){this.readyState='ended'}};
 const g={document:{getElementById:k=>k==='capture'?video:canvas},HTMLMediaElement:{HAVE_CURRENT_DATA:2},performance,
  navigator:{mediaDevices:{getUserMedia:async()=>({getVideoTracks:()=>[track],getTracks:()=>[track]})}},
  FrogVision:{analyze:()=>({board:null,frog:null,confidence:0})},FrogStrategy:{chooseMove:()=>({key:null})},
  chrome:{runtime:{id:'x',onMessage:{addListener(){}},sendMessage:async msg=>{if(msg.type==='VISION_UPDATE')updates++;return {ok:true,ready:false};}}},
  setTimeout,clearTimeout,setInterval,clearInterval,console};
 vm.createContext(g);vm.runInContext(fs.readFileSync(path.join(root,'offscreen.js'),'utf8'),g);
 await g.startCapture('x','stream');
 const timer=setInterval(()=>{video.currentTime+=0.033;},33);
 await sleep(370);
 clearInterval(timer);
 const s=vm.runInContext('capture',g);g.stopCapture();
 assert(s.frameCount>=3,'timer fallback should process frames without any video callback');
 assert(updates>=3,'frames should be sent to worker even when callbacks never arrive');
 console.log('PASS 370ms callback-stall test with '+s.frameCount+' frames and '+updates+' updates');
}
(async()=>{try{await testBackgroundCooldown();await testOffscreenPipeline();await testVideoFallback();console.log('PASS 3 control-loop suites');}catch(err){console.error('FAIL',err.stack);process.exitCode=1;}})();
