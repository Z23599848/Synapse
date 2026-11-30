// Research-only model for application authorization at a local send boundary.
// Run: node advisory/research/queued-release-boundary.mjs
// The existing model deliberately assumes peer-wide approval; not a regression claim against P1.
function runReleaseModel(){
 const results=[];
 // Model an asynchronous peer-wide authorization check followed by the actual
 // local send boundary. Not a browser scheduler or LabChannel implementation.
 function simulate({deadline=10,issued=0,enqueue=1,checkStart=2,checkEnd=4,send=5,withdraw=Infinity,close=Infinity,admissionLoss=Infinity,bufferFull=Infinity}={}){
  if(!(issued<=enqueue&&enqueue<=checkStart&&checkStart<=checkEnd&&checkEnd<=send))throw Error("invalid schedule");
  const objectAllowed=t=>t>=issued&&t<deadline&&t<withdraw;
  const peerAllowed=t=>t<admissionLoss;
  const accepted=objectAllowed(enqueue)&&enqueue<close;
  const peerDecision=peerAllowed(checkEnd);
  const existing=accepted&&peerDecision&&send<close&&send<bufferFull;
  const guarded=existing&&objectAllowed(send)&&peerAllowed(send);
  return {existing,guarded,expiredAtSend:send>=deadline,withdrawnAtSend:send>=withdraw};
 }
 const cases=[
 ["live",{},true,true],
 ["expires during check",{deadline:3},true,false],
 ["expires after check",{deadline:5},true,false],
 ["withdraw during check",{withdraw:3},true,false],
 ["withdraw after check",{withdraw:5},true,false],
 ["already expired",{deadline:1},false,false],
 ["close before send",{close:5},false,false],
 ["backpressure before send",{bufferFull:5},false,false],
 ["peer denies check",{admissionLoss:4},false,false],
 ["peer changes after check",{admissionLoss:5},true,false]
 ];
 for(const [name,options,wantExisting,wantGuarded] of cases){const r=simulate(options);if(r.existing!==wantExisting||r.guarded!==wantGuarded)throw Error(name);results.push({name,...r})}
 let schedules=0,existingSends=0,guardedSends=0,lateObjectSends=0,latePeerSends=0;
 for(let end=2;end<=7;end++)for(let send=end;send<=8;send++)for(let deadline=1;deadline<=9;deadline++)for(let withdraw=1;withdraw<=9;withdraw++)for(let admissionLoss=1;admissionLoss<=9;admissionLoss++){
  const r=simulate({checkEnd:end,send,deadline,withdraw,admissionLoss});schedules++;
  if(r.existing){existingSends++;if(r.expiredAtSend||r.withdrawnAtSend)lateObjectSends++;if(send>=admissionLoss)latePeerSends++}
  if(r.guarded){guardedSends++;if(r.expiredAtSend||r.withdrawnAtSend||send>=admissionLoss)throw Error("guard violation")}
 }
 return {cases,schedules,existingSends,guardedSends,lateObjectSends,latePeerSends,scope:"Deterministic abstract schedules; not frequency, real runtime, or exploit evidence."}
}
console.log(JSON.stringify(runReleaseModel(),null,2));
