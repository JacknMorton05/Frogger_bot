'use strict';
const vm=require('vm'),fs=require('fs'),path=require('path'),assert=require('assert');
const root=path.resolve(__dirname,'..');let now=50000;
function makeContext(variant='new'){
 const commands=[];let focused=true;let pageFocus=false;
 const env={
  Date:{now:()=>now},URL,console,crypto:{randomUUID:()=> 'abc'},
  chrome:{runtime:{getURL:p=>'chrome-extension://t/'+p,onMessage:{addListener(){}}},
   debugger:{onDetach:{addListener(){}},attach:async()=>{},detach:async()=>{},sendCommand:async(_,name,args)=>{
    commands.push({name,args});
    if(name==='Page.getLayoutMetrics')return {cssVisualViewport:{clientWidth:1920,clientHeight:1080}};
    if(name==='Runtime.evaluate')return {result:{value:{focused:pageFocus,width:1920,height:1080}}};
    return {};
   }},
   tabs:{get:async()=>({id:1,windowId:2,active:true,url:'https://happyhopper.org/'}),onUpdated:{addListener(){}},onRemoved:{addListener(){}},onActivated:{addListener(){}}},
   windows:{get:async()=>({focused}),onFocusChanged:{addListener(){}}},
   offscreen:{closeDocument:async()=>{}}
  }, setInterval:()=>1,clearInterval,clearTimeout,setTimeout:(cb,ms)=>setTimeout(cb,0)};
 vm.createContext(env);vm.runInContext(fs.readFileSync(path.join(variant==='new'?root:path.resolve(root,'..','Frogger-Autopilot-v0.1.10'),'background.js'),'utf8'),env);
 const s={id:'abc',ready:true,cancelled:false,windowId:2,tabId:1,lastFrameAt:now,lastSequence:1,lastMoveAt:0,lastClickAt:0,clicksSent:0,clicksRejected:0};
 env.__session=s;vm.runInContext('session = __session',env);
 return {env,s,commands,focusWindow:v=>focused=v,focusPage:v=>pageFocus=v};
}
(async()=>{
 const old=makeContext('old');
 let res=await old.env.sendInput(old.s,{type:'GAME_CLICK_REQUEST',reason:'play-again',sequence:1,x:500,y:320,frameWidth:960,frameHeight:540});
 assert.equal(res.ok,false,'old build unexpectedly clicked despite document focus loss');
 assert(old.commands.some(o=>o.name==='Runtime.evaluate'));
 assert(!old.commands.some(o=>o.name==='Input.dispatchMouseEvent'));
 console.log('PASS reproduced v0.1.10 focus gate rejects otherwise eligible game click');
 const n=makeContext();
 res=await n.env.sendInput(n.s,{type:'GAME_CLICK_REQUEST',reason:'play-again',sequence:1,x:500,y:320,frameWidth:960,frameHeight:540});
 assert.equal(res.ok,true,JSON.stringify(res));
 const mouse=n.commands.filter(o=>o.name==='Input.dispatchMouseEvent').map(o=>o.args);
 assert.deepStrictEqual(mouse.map(m=>m.type),['mouseMoved','mousePressed','mouseReleased']);
 assert.equal(mouse[1].button,'left');assert.equal(mouse[2].buttons,0);
 assert.equal(mouse[1].x,1000);assert.equal(mouse[1].y,640);
 assert.equal(n.s.clicksSent,1);
 console.log('PASS new gesture delivered to viewport despite main-page document.hasFocus=false');
 now+=1400;n.focusWindow(false);n.s.lastSequence=2;n.s.lastFrameAt=now;
 res=await n.env.sendInput(n.s,{type:'GAME_CLICK_REQUEST',reason:'play-again',sequence:2,x:500,y:320,frameWidth:960,frameHeight:540});
 assert(!res.ok);assert.equal(n.s.clicksRejected,1);assert.equal(n.commands.filter(o=>o.name==='Input.dispatchMouseEvent').length,3);
 console.log('PASS separate window-focus safety gate is preserved');
 now+=1400;n.focusWindow(true);n.s.lastSequence=3;n.s.lastFrameAt=now;
 res=await n.env.sendInput(n.s,{type:'GAME_CLICK_REQUEST',reason:'random',sequence:3,x:500,y:320,frameWidth:960,frameHeight:540});
 assert(!res.ok);
 console.log('PASS unapproved game click reasons rejected');
})().catch(err=>{console.error(err.stack);process.exitCode=1});
