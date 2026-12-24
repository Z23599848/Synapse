// Test-only reducer for bounded PeerLab diagnostics; import is silent.
// No raw peer identifiers, SDP, addresses or arbitrary diagnostic strings returned.
// Local rounded times only; neither polling frequency nor network RTT is measured.
export function summarizeTrace(trace){
 if(!trace||!Array.isArray(trace.events)||trace.events.length>32)return {usable:false,reason:"invalid-trace"};
 const events=trace.events;let prior=-1;
 for(const e of events){if(!e||!Number.isInteger(e.ms)||e.ms<0||e.ms<prior)return {usable:false,reason:"invalid-time"};prior=e.ms;}
 const names=["created","channel-attached","hello-sent","hello-received","authenticated-ready"];
 const marks={};for(const name of names){const found=events.filter(e=>e.event===name);if(found.length!==1)return {usable:false,reason:"missing-or-duplicate-"+name};marks[name]=found[0].ms;}
 const ready=marks["authenticated-ready"],sent=marks["hello-sent"],received=marks["hello-received"],attached=marks["channel-attached"];
 if(trace.state!=="ready"||attached<marks.created||sent<attached||received<attached||ready<Math.max(sent,received))return {usable:false,reason:"not-ready-or-invalid-order"};
 return {usable:true,creationToReadyMs:ready-marks.created,attachToReadyMs:ready-attached,firstHelloToReadyMs:ready-Math.min(sent,received),helloOrder:sent<received?"sent-first":received<sent?"received-first":"same-ms",fallbackWakeups:null};
}
