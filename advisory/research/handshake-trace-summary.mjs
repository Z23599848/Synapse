// Research-only, no runtime imports. Reduce existing bounded PeerLab diagnostics.
// Does not measure polling or exact readyState transition times. Times are local to each peer.
// Run self-test: node advisory/research/handshake-trace-summary.mjs
function summarizeTrace(trace){
 if(!trace||!Array.isArray(trace.events)||trace.events.length>32)return {usable:false,reason:"invalid-trace"};
 const events=trace.events;let prior=-1;
 for(const e of events){if(!e||!Number.isInteger(e.ms)||e.ms<0||e.ms<prior)return {usable:false,reason:"invalid-time"};prior=e.ms;}
 const names=["created","channel-attached","hello-sent","hello-received","authenticated-ready"];
 const marks={};for(const name of names){const found=events.filter(e=>e.event===name);if(found.length!==1)return {usable:false,reason:"missing-or-duplicate-"+name};marks[name]=found[0].ms;}
 const ready=marks["authenticated-ready"],sent=marks["hello-sent"],received=marks["hello-received"],attached=marks["channel-attached"];
 if(trace.state!=="ready"||attached<marks.created||sent<attached||received<attached||ready<Math.max(sent,received))return {usable:false,reason:"not-ready-or-invalid-order"};
 return {usable:true,creationToReadyMs:ready-marks.created,attachToReadyMs:ready-attached,firstHelloToReadyMs:ready-Math.min(sent,received),helloOrder:sent<received?"sent-first":received<sent?"received-first":"same-ms",fallbackWakeups:null};
}
function selfTest(){
 const mk=(order,extra={})=>({state:"ready",events:[{event:"created",ms:0},{event:"channel-attached",ms:10},...order.map((event,i)=>({event,ms:20+10*i})),{event:"authenticated-ready",ms:40}],...extra});
 const a=mk(["hello-sent","hello-received"]),b=mk(["hello-received","hello-sent"]);
 const tests=[summarizeTrace(a).helloOrder==="sent-first",summarizeTrace(b).helloOrder==="received-first",summarizeTrace(a).attachToReadyMs===30,summarizeTrace(a).fallbackWakeups===null,!summarizeTrace(mk(["hello-sent"])).usable,!summarizeTrace(mk(["hello-sent","hello-received"],{state:"closed"})).usable,!summarizeTrace(mk(["hello-sent","hello-sent","hello-received"])).usable,!summarizeTrace({state:"ready",events:[{event:"created",ms:2},{event:"channel-attached",ms:1}]}).usable,!summarizeTrace({state:"ready",events:Array.from({length:33},()=>({event:"ice",ms:0}))}).usable];
 if(tests.some(x=>!x))throw Error("trace reducer self-test failure");
 return {tests:tests.length,passed:tests.length};
}
export {summarizeTrace};
console.log(JSON.stringify({case:"trace-summary-self-test",...selfTest()}));
