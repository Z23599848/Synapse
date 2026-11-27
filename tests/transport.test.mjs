import test from "node:test";
import assert from "node:assert/strict";
import {LabChannel,parseFrame,LIMITS,PeerLab} from "../src/transport/session.mjs";
import {createIdentity,randomNonce} from "../src/identity/identity.mjs";
class Channel extends EventTarget{
  readyState="connecting";bufferedAmount=0;sent=[];label="synapse-p1";ordered=true;maxRetransmits=null;maxPacketLifeTime=null;
  send(data){this.sent.push(data);queueMicrotask(()=>{if(this.other?.readyState==="open")this.other.dispatchEvent(new MessageEvent("message",{data}))})}
  close(){this.readyState="closed"}
  open(){this.readyState="open";this.dispatchEvent(new Event("open"))}
}
const tick=()=>new Promise(r=>setTimeout(r,0));
async function pair(t){const a=new Channel(),b=new Channel();a.other=b;b.other=a;const session=randomNonce();const x=new LabChannel(a,session),y=new LabChannel(b,session);t.after(()=>{x.close();y.close()});a.open();b.open();await tick();return {a,b,x,y,session}}
test("HELLO then synthetic ping/pong",async t=>{const {x,y}=await pair(t);assert.ok(x.ready&&y.ready);assert.ok(await x.ping()>=0);assert.equal(x.samples.length,1)});
test("out of sequence frame fails closed",async t=>{const {a,x,session}=await pair(t);a.dispatchEvent(new MessageEvent("message",{data:JSON.stringify({v:1,type:"PING",session,seq:99,nonce:randomNonce()})}));assert.equal(x.closed,true)});
test("wrong session, oversize and extra fields rejected",()=>{const session=randomNonce(),f={v:1,type:"HELLO",session,seq:1,nonce:randomNonce()};assert.throws(()=>parseFrame(JSON.stringify(f),randomNonce(),1));assert.throws(()=>parseFrame("x".repeat(LIMITS.frame+1),session,1));assert.throws(()=>parseFrame(JSON.stringify({...f,extra:1}),session,1))});
test("backpressure closes and rejects",async t=>{const {a,x}=await pair(t);a.bufferedAmount=LIMITS.queue;await assert.rejects(x.ping(),/Backpressure/);assert.ok(x.closed)});
test("ping cap enforced",async t=>{const {x}=await pair(t);x.samples=Array(LIMITS.samples).fill(1);assert.throws(()=>x.ping(),/not allowed/)});
test("unexpected PONG fails closed",async t=>{const {a,x,session}=await pair(t);a.dispatchEvent(new MessageEvent("message",{data:JSON.stringify({v:1,type:"PONG",session,seq:2,nonce:randomNonce()})}));assert.ok(x.closed)});
test("close rejects pending ping",async t=>{const {x}=await pair(t);const p=x.ping();x.close("manual");await assert.rejects(p,/manual/)});
class PC extends EventTarget{
  iceGatheringState="complete";connectionState="new";remoteCalls=0;
  createDataChannel(){return new Channel()}
  async createOffer(){return {type:"offer",sdp:"synthetic offer"}}
  async createAnswer(){return {type:"answer",sdp:"synthetic answer"}}
  async setLocalDescription(d){this.localDescription=d}
  async setRemoteDescription(d){this.remoteCalls++;this.remoteDescription=d}
  close(){this.connectionState="closed"}
}
test("signed offer and answer are verified before remote SDP",async t=>{
  const a=await createIdentity(),b=await createIdentity();const x=new PeerLab(a,b.peerId,{pcFactory:()=>new PC()}),y=new PeerLab(b,a.peerId,{pcFactory:()=>new PC()});t.after(()=>{x.close();y.close()});
  const offer=await x.offer();assert.equal(x.pc.remoteCalls,0);const answer=await y.answer(offer);assert.equal(y.pc.remoteCalls,1);await x.accept(answer);assert.equal(x.pc.remoteCalls,1);assert.ok(x.verified&&y.verified);assert.throws(()=>x.ping(),/Not authenticated/);
});
test("tampered signal never reaches remote SDP",async t=>{
  const a=await createIdentity(),b=await createIdentity();const x=new PeerLab(a,b.peerId,{pcFactory:()=>new PC()}),y=new PeerLab(b,a.peerId,{pcFactory:()=>new PC()});t.after(()=>{x.close();y.close()});const offer=JSON.parse(await x.offer());offer.body.sdp+="!";
  await assert.rejects(y.answer(JSON.stringify(offer)),/signature/);assert.equal(y.pc.remoteCalls,0);assert.ok(y.closed)
});

test("verified early HELLO waits for local open and never grants early readiness",t=>{
  const a=new Channel(),session=randomNonce(),x=new LabChannel(a,session);
  t.after(()=>x.close());
  a.dispatchEvent(new MessageEvent("message",{data:JSON.stringify({v:1,type:"HELLO",session,seq:1,nonce:randomNonce()})}));
  assert.equal(x.closed,false);assert.equal(x.ready,false);assert.throws(()=>x.ping());
  a.open();assert.equal(x.ready,true);assert.equal(a.sent.length,1);
});
test("answer acceptance installs protocol before remote description may trigger channel events",async t=>{
  const a=await createIdentity(),b=await createIdentity(),pc=new PC();
  const x=new PeerLab(a,b.peerId,{pcFactory:()=>pc}),y=new PeerLab(b,a.peerId,{pcFactory:()=>new PC()});
  t.after(()=>{x.close();y.close()});const offer=await x.offer(),answer=await y.answer(offer);
  const original=pc.setRemoteDescription.bind(pc);
  pc.setRemoteDescription=async d=>{assert.ok(x.verified&&x.protocol);assert.equal(x.state,"connecting");await original(d)};
  await x.accept(answer);assert.equal(pc.remoteCalls,1);
});

test("temporary disconnected state recovers without closing authenticated transport",async t=>{
 const a=await createIdentity(),b=await createIdentity(),pc=new PC(),x=new PeerLab(a,b.peerId,{pcFactory:()=>pc,disconnectGraceMs:25});t.after(()=>x.close());
 pc.connectionState="disconnected";pc.dispatchEvent(new Event("connectionstatechange"));assert.equal(x.closed,false);
 pc.connectionState="connected";pc.dispatchEvent(new Event("connectionstatechange"));
 await new Promise(r=>setTimeout(r,45));assert.equal(x.closed,false);assert.equal(x.disconnectTimer,null);
 assert.equal(x.diagnostics().events.at(-1).connection,"connected");
});
test("persistent disconnect closes after bounded grace; failed closes immediately",async t=>{
 const a=await createIdentity(),b=await createIdentity();
 const x=new PeerLab(a,b.peerId,{pcFactory:()=>new PC(),disconnectGraceMs:10}),y=new PeerLab(a,b.peerId,{pcFactory:()=>new PC(),disconnectGraceMs:1000});t.after(()=>{x.close();y.close()});
 x.pc.connectionState="disconnected";x.pc.dispatchEvent(new Event("connectionstatechange"));
 await new Promise(r=>setTimeout(r,40));assert.equal(x.closed,true);assert.match(x.diagnostics().closeReason,/grace expired/);
 y.pc.connectionState="failed";y.pc.dispatchEvent(new Event("connectionstatechange"));assert.equal(y.closed,true);
});

test("responder open first does not send HELLO before initiator can receive",async t=>{
  const a=new Channel(),b=new Channel();a.other=b;b.other=a;const session=randomNonce();
  const x=new LabChannel(a,session,{initiator:true}),y=new LabChannel(b,session,{initiator:false});
  t.after(()=>{x.close();y.close()});
  b.open();await tick();assert.equal(b.sent.length,0);assert.equal(y.ready,false);
  a.open();await tick();assert.ok(x.ready&&y.ready);assert.equal(a.sent.length,1);assert.equal(b.sent.length,1);
  assert.ok(await x.ping()>=0);
});
test("open state without open event is observed within bounded handshake",async t=>{
  const a=new Channel(),b=new Channel();a.other=b;b.other=a;const session=randomNonce();
  const trace=[];
  const x=new LabChannel(a,session,{initiator:true,onHandshake:e=>trace.push(e)}),y=new LabChannel(b,session,{initiator:false});
  t.after(()=>{x.close();y.close()});
  b.open();a.readyState="open";
  const deadline=performance.now()+1000;
  while(!x.ready&&performance.now()<deadline)await new Promise(r=>setTimeout(r,10));
  assert.ok(x.ready&&y.ready);assert.deepEqual(trace,["hello-sent","hello-received"]);
  assert.equal(a.sent.length,1);assert.equal(b.sent.length,1);
  a.dispatchEvent(new Event("open"));assert.equal(a.sent.length,1);
});
test("responder receiving HELLO before open waits for usable channel",async t=>{
  const a=new Channel(),session=randomNonce(),x=new LabChannel(a,session,{initiator:false});
  t.after(()=>x.close());
  a.dispatchEvent(new MessageEvent("message",{data:JSON.stringify({v:1,type:"HELLO",session,seq:1,nonce:randomNonce()})}));
  assert.equal(a.sent.length,0);assert.equal(x.ready,false);assert.throws(()=>x.ping());
  a.open();assert.ok(x.ready);assert.equal(a.sent.length,1);
});
