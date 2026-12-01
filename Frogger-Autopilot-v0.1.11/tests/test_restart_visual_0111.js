'use strict';
const path=require('path'),fs=require('fs'),vm=require('vm'),assert=require('assert');
const root=path.resolve(__dirname,'..');let now=10000;
const env={
 document:{getElementById:()=>({getContext:()=>({})})},navigator:{},console,
 chrome:{runtime:{id:'x',onMessage:{addListener(){}},sendMessage:async()=>({ok:true})}},
 performance:{now:()=>now},setInterval:()=>{},clearInterval:()=>{},clearTimeout:()=>{},setTimeout:()=>{},HTMLMediaElement:{}
};
vm.createContext(env);vm.runInContext(fs.readFileSync(path.join(root,'offscreen.js'),'utf8'),env);
const b={left:0,right:895,width:896,cell:64,rowStep:64,xCenters:Array.from({length:13},(_,i)=>64+i*64),yCenters:Array.from({length:13},(_,i)=>100+i*64)};
const homes=[0,3,6,9,12].map((col,index)=>({index,col,x:b.xCenters[col],empty:true,occupied:false,crocodile:false}));
const vision={board:b,frog:{row:12,col:6,x:b.xCenters[6],y:b.yCenters[12],confidence:.98},homes,lanes:[],confidence:.98,screen:null};
const s={id:'x',state:{previousLanes:{old:1},riverFlows:{old:1},roadFlows:{old:1},laneSamples:{old:1}},
  awaitingRestart:true,progress:{level:7,targetHomeIndex:4,maxFilled:4,fullStreak:0,sawFull:false,
    clearStreak:0,lastHomeAttempt:null,sawNameEntry:true},failedConfirmations:2,inputBlocked:null};
env.decide(s,vision,now);
assert.equal(s.awaitingRestart,false);
assert.equal(s.progress.level,1);
assert.equal(s.progress.targetHomeIndex,null);
assert.equal(s.state.previousLanes.old,undefined);
assert(s.retryAt>now);
console.log('PASS waits for new playable frog image before resetting level/home/motion state');
