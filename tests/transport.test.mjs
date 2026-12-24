import {PinnedNameLookup,NAME_LOOKUP_LIMITS} from "../src/discovery/name-lookup.mjs";
import {DirectNameDiscovery} from "../src/discovery/name-discovery.mjs";
import {openPersistentNameTable,issueNameRecord} from "../src/identity/names.mjs";
import {deviceLedgerStorage} from "./support/strict-scope-storage.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {summarizeTrace} from "./support/handshake-trace-summary.mjs";
import {LabChannel,parseFrame,LIMITS,INBOUND_AUTH_LIMITS,OUTBOUND_AUTH_LIMITS,PeerLab,authenticatedPeerBinding} from "../src/transport/session.mjs";
import {DiscoveryNode} from "../src/discovery/node.mjs";
import {createIdentity,randomNonce} from "../src/identity/identity.mjs";
class Channel extends EventTarget{
  readyState="connecting";bufferedAmount=0;sent=[];label="synapse-p1";ordered=true;maxRetransmits=null;maxPacketLifeTime=null;
  send(data){this.sent.push(data);queueMicrotask(()=>{if(this.other?.readyState==="open")this.other.dispatchEvent(new MessageEvent("message",{data}))})}
  close(){this.readyState="closed"}
  open(){this.readyState="open";this.dispatchEvent(new Event("open"))}
}
const tick=()=>new Promise(r=>setTimeout(r,0));
async function pair(t,xopts={},yopts={}){const a=new Channel(),b=new Channel();a.other=b;b.other=a;const session=randomNonce();const x=new LabChannel(a,session,xopts),y=new LabChannel(b,session,yopts);t.after(()=>{x.close();y.close()});a.open();b.open();await tick();return {a,b,x,y,session}}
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

async function signedChannelPair(t,a,b){
 const x=new PeerLab(a,b.peerId,{pcFactory:()=>new PC()}),y=new PeerLab(b,a.peerId,{pcFactory:()=>new PC()});
 t.after(()=>{x.close();y.close()});
 const offer=await x.offer(),answer=await y.answer(offer);await x.accept(answer);
 const remote=new Channel(),event=new Event("datachannel");Object.defineProperty(event,"channel",{value:remote});
 y.pc.dispatchEvent(event);
 x.channel.other=remote;remote.other=x.channel;
 assert.equal(authenticatedPeerBinding(x.protocol),null);
 remote.open();x.channel.open();await tick();
 assert.ok(x.protocol.ready&&y.protocol.ready);
 return {x,y};
}
test("restricted admission binds verified signaling identities, not caller labels",async t=>{
 const [a,b,c]=await Promise.all(Array.from({length:3},()=>createIdentity())),{x,y}=await signedChannelPair(t,a,b);
 assert.deepEqual(authenticatedPeerBinding(x.protocol),{local:a.peerId,peerId:b.peerId});
 assert.ok(Object.isFrozen(authenticatedPeerBinding(x.protocol)));
 const node=new DiscoveryNode(a,{restrictedAdmission:true,allowAdmission:()=>true});t.after(()=>node.close());
 assert.throws(()=>node.attach(c.peerId,x.protocol),/admission/);
 assert.throws(()=>node.attach(b.peerId,y.protocol),/admission/);
 assert.throws(()=>node.attach(b.peerId,{ready:true,closed:false,setDiscoveryHandler(){}}),/admission/);
 assert.equal(node.resourceStats().identities,0);
 node.attach(b.peerId,x.protocol);assert.equal(node.resourceStats().identities,1);
 x.close();assert.equal(authenticatedPeerBinding(x.protocol),null);
});
test("restricted admission default deny and nonliteral policy decisions do not allocate",async t=>{
 const [a,b]=await Promise.all([createIdentity(),createIdentity()]),{x}=await signedChannelPair(t,a,b);
 for(const policy of [undefined,()=>false,()=>1,()=>Promise.resolve(true),async()=>{throw Error("failed")},()=>{throw Error("failed")}]){
  const n=new DiscoveryNode(a,{restrictedAdmission:true,...(policy?{allowAdmission:policy}:{})});
  assert.throws(()=>n.attach(b.peerId,x.protocol),/admission/);
  assert.deepEqual(n.resourceStats(),{identities:0,frames:0,bytes:0,inFlight:0});
  n.close();
 }
 assert.throws(()=>new DiscoveryNode(a,{restrictedAdmission:1}),/admission policy/);
});
test("restricted admission revocation blocks future inbound work and retains quotas",async t=>{
 const [a,b]=await Promise.all([createIdentity(),createIdentity()]),{x,y}=await signedChannelPair(t,a,b);
 let allowed=true;const n=new DiscoveryNode(a,{restrictedAdmission:true,allowAdmission:p=>allowed&&p.local===a.peerId&&p.peerId===b.peerId});t.after(()=>n.close());
 n.attach(b.peerId,x.protocol);
 y.protocol.setDiscoveryHandler(()=>{});
 const send=()=>y.protocol.sendDiscovery(JSON.stringify({v:0,type:"NEIGHBOR_QUERY",id:randomNonce(),body:{limit:1}}));
 send();await tick();await x.protocol.discoveryQueue;
 assert.equal(n.resourceStats().frames,1);allowed=false;send();await tick();await x.protocol.discoveryQueue;
 assert.equal(x.protocol.closed,true);assert.equal(n.links.size,0);assert.equal(n.resourceStats().frames,1);assert.equal(n.resourceStats().identities,1);
});
test("restricted admission explicit sweep and stale state reject outbound discovery",async t=>{
 const [a,b]=await Promise.all([createIdentity(),createIdentity()]),{x}=await signedChannelPair(t,a,b);
 let allowed=true;const n=new DiscoveryNode(a,{restrictedAdmission:true,allowAdmission:()=>allowed});t.after(()=>n.close());
 n.attach(b.peerId,x.protocol);const state=n.live(b.peerId);
 allowed=false;assert.equal(n.enforceAdmission(),1);assert.equal(n.enforceAdmission(),0);assert.ok(x.protocol.closed);
 assert.throws(()=>n.send(state,"NEIGHBOR_QUERY",randomNonce(),{limit:1}),/stale link/);
 assert.equal(n.resourceStats().identities,1);
});
test("restricted admission skips revoked links in positive contact broadcast",async t=>{
 const [a,b,c]=await Promise.all(Array.from({length:3},()=>createIdentity()));
 const {x,y}=await signedChannelPair(t,a,b),{x:u,y:v}=await signedChannelPair(t,a,c);
 const pins=new Set([b.peerId,c.peerId]);const n=new DiscoveryNode(a,{restrictedAdmission:true,allowAdmission:p=>pins.has(p.peerId)});t.after(()=>n.close());
 n.attach(b.peerId,x.protocol);n.attach(c.peerId,u.protocol);let received=0;
 y.protocol.setDiscoveryHandler(()=>{throw Error("revoked recipient")});v.protocol.setDiscoveryHandler(()=>{received++});
 pins.delete(b.peerId);await n.advertise(true);await tick();await v.protocol.discoveryQueue;
 assert.ok(x.protocol.closed);assert.equal(n.links.has(b.peerId),false);assert.equal(received,1);assert.equal(y.protocol.discoveryReceived,0);
});

test("reserved rate class isolates independently pinned peers and preserves admission",async t=>{
 const [a,b,c,d]=await Promise.all(Array.from({length:4},()=>createIdentity()));
 const {x,y}=await signedChannelPair(t,a,b),{x:u,y:v}=await signedChannelPair(t,a,c),{x:w,y:z}=await signedChannelPair(t,a,d);
 const approved=new Set([b.peerId,c.peerId]);const reserved=[c.peerId,d.peerId];let now=0;
 const n=new DiscoveryNode(a,{restrictedAdmission:true,allowAdmission:p=>approved.has(p.peerId),rate:{clock:()=>now,peerBurst:2,sharedBurst:1,reservedBurst:1,reservedPeers:reserved}});t.after(()=>n.close());
 reserved.push(b.peerId); // later caller mutation must not change class membership
 n.attach(b.peerId,x.protocol);n.attach(c.peerId,u.protocol);assert.throws(()=>n.attach(d.peerId,w.protocol),/admission/);
 y.protocol.setDiscoveryHandler(()=>{});v.protocol.setDiscoveryHandler(()=>{});
 const frame=()=>JSON.stringify({v:0,type:"NEIGHBOR_QUERY",id:randomNonce(),body:{limit:1}});
 await n.receive(b.peerId,frame());await assert.rejects(n.receive(b.peerId,frame()),/rate budget/);
 await n.receive(c.peerId,frame());await assert.rejects(n.receive(c.peerId,frame()),/rate budget/);
 assert.equal(n.resourceStats().frames,2);assert.equal(n.resourceStats().identities,2);
 approved.delete(c.peerId);now=1000;
 await assert.rejects(n.receive(c.peerId,frame()),/admission/);assert.ok(u.protocol.closed);
 assert.equal(n.rateStats().denied,2);
 await n.receive(b.peerId,frame());assert.equal(n.resourceStats().frames,3);
});

async function gateUntil(fn){const end=performance.now()+2000;while(!fn()){if(performance.now()>end)throw Error("Inbound gate test timeout");await new Promise(r=>setTimeout(r,5))}}
const gateDelay=ms=>new Promise(r=>setTimeout(r,ms));
test("inbound gate preserves order and one check at a time before dispatch",async t=>{
 let calls=0,release;const {x,y}=await pair(t,{inboundAuthorization:{check:()=>{calls++;return new Promise(r=>{release=r})}}});
 const received=[];x.setDiscoveryHandler(v=>received.push(v));
 y.sendDiscovery("one");y.sendDiscovery("two");
 await gateUntil(()=>calls===1);assert.deepEqual(received,[]);
 release(true);await gateUntil(()=>calls===2);assert.deepEqual(received,["one"]);
 release(true);await gateUntil(()=>received.length===2);assert.deepEqual(received,["one","two"]);
});
test("inbound gate checks PING before PONG and PONG before sample",async t=>{
 let calls=0;const cfg={inboundAuthorization:{check:()=>{calls++;return true}}};
 const {x,y}=await pair(t,cfg,cfg);assert.ok(await y.ping()>=0);assert.equal(calls,2);assert.equal(x.receivedPings,1);assert.equal(y.samples.length,1);
});
test("inbound denied PING emits no PONG",async t=>{
 const {x,y,a}=await pair(t,{inboundAuthorization:{check:()=>false}});
 const pending=y.ping();const handled=assert.rejects(pending,/manual/);
 await gateUntil(()=>x.closed);assert.equal(x.receivedPings,0);assert.equal(a.sent.length,1);y.close("manual");await handled;
});
test("inbound gate rejects nonliteral approval and never delivers discovery",async t=>{
 for(const check of [()=>1,()=>Promise.resolve("true"),()=>{throw Error("storage failed")}]){
  const {x,y}=await pair(t,{inboundAuthorization:{check}});let n=0;x.setDiscoveryHandler(()=>n++);
  y.sendDiscovery("payload");await gateUntil(()=>x.closed);assert.equal(n,0);
 }
});
test("inbound queue fails closed at fixed capacity even with pending check",async t=>{
 let calls=0,release;const {x,y}=await pair(t,{inboundAuthorization:{check:()=>{calls++;return new Promise(r=>{release=r})}}});
 let delivered=0;x.setDiscoveryHandler(()=>delivered++);
 y.sendDiscovery("first");await gateUntil(()=>calls===1);
 for(let i=0;i<INBOUND_AUTH_LIMITS.frames;i++)y.sendDiscovery("queued");
 await gateUntil(()=>x.closed);release(true);await tick();assert.equal(calls,1);assert.equal(delivered,0);
});
test("inbound authorization timeout and manual close ignore late success",async t=>{
 for(const manual of [false,true]){
  let release,calls=0;const {x,y}=await pair(t,{inboundAuthorization:{timeoutMs:100,check:()=>{calls++;return new Promise(r=>{release=r})}}});
  let delivered=0;x.setDiscoveryHandler(()=>delivered++);
  y.sendDiscovery("one");y.sendDiscovery("two");await gateUntil(()=>calls===1);
  if(manual)x.close("manual");else await gateUntil(()=>x.closed);
  release(true);await gateDelay(150);assert.equal(calls,1);assert.equal(delivered,0);assert.equal(x.closed,true);
 }
});
test("invalid sequence is rejected without invoking inbound authorization",async t=>{
 let n=0;const {x,a,session}=await pair(t,{inboundAuthorization:{check:()=>{n++;return true}}});
 a.dispatchEvent(new MessageEvent("message",{data:JSON.stringify({v:1,type:"PING",session,seq:99,nonce:randomNonce()})}));
 assert.equal(x.closed,true);assert.equal(n,0);
});
test("invalid inbound gate configuration fails before peer allocation",async()=>{
 const [a,b]=await Promise.all([createIdentity(),createIdentity()]);let allocations=0;
 for(const inboundAuthorization of [true,{check:()=>true,timeoutMs:99},{check:()=>true,timeoutMs:2001},{check:1},{check:()=>true,extra:1}])
  assert.throws(()=>new PeerLab(a,b.peerId,{inboundAuthorization,pcFactory:()=>{allocations++;return new PC()}}),/Invalid inbound authorization/);
 assert.equal(allocations,0);
});

test("outbound authorization serializes discovery and preserves wire sequence",async t=>{
 let calls=0,release;const {x,y,a}=await pair(t,{outboundAuthorization:{check:()=>{calls++;return new Promise(r=>{release=r})}}});
 const received=[];y.setDiscoveryHandler(v=>received.push(v));
 x.sendDiscovery("one");x.sendDiscovery("two");await gateUntil(()=>calls===1);
 assert.equal(a.sent.length,1);release(true);await gateUntil(()=>calls===2);
 assert.equal(a.sent.length,2);release(true);await gateUntil(()=>received.length===2);
 assert.deepEqual(received,["one","two"]);assert.deepEqual(a.sent.map(w=>JSON.parse(w).seq),[1,2,3]);
});
test("outbound checks cover both PING and automatic PONG",async t=>{
 let calls=0;const cfg={outboundAuthorization:{check:()=>{calls++;return true}}};
 const {x,y}=await pair(t,cfg,cfg);assert.ok(await x.ping()>=0);assert.equal(calls,2);assert.equal(y.receivedPings,1);
});
test("outbound denied direct ping never transmits",async t=>{
 const {x,y,a}=await pair(t,{outboundAuthorization:{check:()=>false}});
 await assert.rejects(x.ping(),/Outbound authorization denied/);assert.equal(a.sent.length,1);assert.equal(y.receivedPings,0);assert.ok(x.closed);
});
test("outbound denial prevents automatic PONG",async t=>{
 const {x,y,a}=await pair(t,{outboundAuthorization:{check:()=>false}});
 const p=y.ping(),handled=assert.rejects(p,/manual/);await gateUntil(()=>x.closed);
 assert.equal(a.sent.length,1);y.close("manual");await handled;
});
test("outbound nonliteral approvals and rejection discard discovery",async t=>{
 for(const check of [()=>1,()=>Promise.resolve("true"),()=>{throw Error("storage failed")}]){const {x,y,a}=await pair(t,{outboundAuthorization:{check}});let n=0;y.setDiscoveryHandler(()=>n++);x.sendDiscovery("one");await gateUntil(()=>x.closed);assert.equal(n,0);assert.equal(a.sent.length,1)}
});
test("outbound queue overflow closes and drops queued frames",async t=>{
 let calls=0,release;const {x,y,a}=await pair(t,{outboundAuthorization:{check:()=>{calls++;return new Promise(r=>{release=r})}}});
 y.setDiscoveryHandler(()=>{});x.sendDiscovery("first");await gateUntil(()=>calls===1);
 for(let i=1;i<OUTBOUND_AUTH_LIMITS.frames;i++)x.sendDiscovery("queued");
 assert.throws(()=>x.sendDiscovery("overflow"),/Outbound authorization queue limit/);assert.ok(x.closed);release(true);await tick();assert.equal(calls,1);assert.equal(a.sent.length,1);
});
test("outbound timeout and close prevent late transmission",async t=>{
 for(const manual of [false,true]){let release;const {x,a}=await pair(t,{outboundAuthorization:{timeoutMs:100,check:()=>new Promise(r=>{release=r})}});
 x.sendDiscovery("one");await gateUntil(()=>!!release);if(manual)x.close("manual");else await gateUntil(()=>x.closed);
 release(true);await gateDelay(150);assert.equal(a.sent.length,1);assert.ok(x.closed)}
});
test("outbound rechecks backpressure at send time",async t=>{
 let release;const {x,a}=await pair(t,{outboundAuthorization:{check:()=>new Promise(r=>{release=r})}});
 const p=x.ping(),handled=assert.rejects(p,/Backpressure/);await gateUntil(()=>!!release);a.bufferedAmount=LIMITS.queue;release(true);await handled;assert.equal(a.sent.length,1);assert.ok(x.closed);
});
test("invalid outbound config denies before peer allocation",async()=>{
 const [a,b]=await Promise.all([createIdentity(),createIdentity()]);let allocations=0;
 for(const outboundAuthorization of [true,{check:()=>true,timeoutMs:99},{check:()=>true,timeoutMs:2001},{check:1},{check:()=>true,extra:1}])
  assert.throws(()=>new PeerLab(a,b.peerId,{outboundAuthorization,pcFactory:()=>{allocations++;return new PC()}}),/Invalid outbound authorization/);
 assert.equal(allocations,0);
});

async function nameDiscoveryFixture(t){
 const [a,b,c]=await Promise.all(Array.from({length:3},()=>createIdentity())),networkId=c.peerId,clock=()=>1700000000000;
 const {x,y}=await signedChannelPair(t,a,b);
 let send=true,receive=true,disclose=true;
 const A=new DiscoveryNode(a,{restrictedAdmission:true,allowAdmission:p=>p.peerId===b.peerId,restrictedDisclosure:true,allowDisclosure:p=>disclose&&p.kind==="name"});
 const B=new DiscoveryNode(b,{restrictedAdmission:true,allowAdmission:p=>p.peerId===a.peerId});
 const table=async i=>openPersistentNameTable({networkId,verifierPeerId:i.peerId,provision:true,factory:deviceLedgerStorage().factory,allow:()=>true,clock});
 const ta=await table(a),tb=await table(b);
 t.after(()=>{A.close();B.close();ta.close();tb.close()});
 A.attach(b.peerId,x.protocol);B.attach(a.peerId,y.protocol);
 const na=new DirectNameDiscovery(A,networkId,{table:ta,allowSend:()=>send,clock});
 const nb=new DirectNameDiscovery(B,networkId,{table:tb,allowReceive:()=>receive,clock});
 const issue=(i,name,seq,extra={})=>issueNameRecord(i,{networkId,name,seq,allow:()=>true,clock,...extra});
 return {a,b,c,A,B,x,y,ta,tb,na,nb,issue,networkId,clock,denySend:()=>{send=false},denyReceive:()=>{receive=false},denyDisclosure:()=>{disclose=false}};
}
test("direct signed name publication and withdrawal on authenticated link",async t=>{
 const f=await nameDiscoveryFixture(t);
 await f.na.publish(f.b.peerId,await f.issue(f.a,"genesis",1));await tick();await f.y.protocol.discoveryQueue;
 assert.deepEqual(await f.tb.resolve("genesis"),{status:"single-candidate",roots:[f.a.peerId]});
 await f.na.publish(f.b.peerId,await f.issue(f.a,"",2));await tick();await f.y.protocol.discoveryQueue;
 assert.equal((await f.tb.resolve("genesis")).status,"not-found");assert.equal(f.B.resourceStats().frames,2);
});
test("direct name publication denies unowned roots, wrong network and disclosure policy",async t=>{
 const f=await nameDiscoveryFixture(t);
 await assert.rejects(f.na.publish(f.b.peerId,await f.issue(f.c,"genesis",1)),/Unexpected name/);
 await assert.rejects(f.na.publish(f.b.peerId,await f.issue(f.a,"genesis",1,{networkId:f.b.peerId})),/Unexpected name/);
 f.denyDisclosure();await assert.rejects(f.na.publish(f.b.peerId,await f.issue(f.a,"genesis",1)),/publication denied/);
 assert.equal(f.x.protocol.discoverySent,0);
});
test("direct name reception denies third-party records and leaves history empty",async t=>{
 const f=await nameDiscoveryFixture(t);
 f.x.protocol.sendDiscovery(JSON.stringify({v:0,type:"NAME_ADVERTISE",id:randomNonce(),body:{record:await f.issue(f.c,"genesis",1)}}));
 await tick();await f.y.protocol.discoveryQueue;assert.ok(f.y.closed);
 assert.equal((await f.tb.resolve("genesis")).status,"not-found");
});
test("direct name reception denies revoked local policy",async t=>{
 const f=await nameDiscoveryFixture(t);f.denyReceive();
 await f.na.publish(f.b.peerId,await f.issue(f.a,"genesis",1));await tick();await f.y.protocol.discoveryQueue;
 assert.ok(f.y.closed);assert.equal((await f.tb.resolve("genesis")).status,"not-found");
});
test("direct name reception rejects stale record after withdrawal",async t=>{
 const f=await nameDiscoveryFixture(t),first=await f.issue(f.a,"genesis",1);
 await f.na.publish(f.b.peerId,first);await tick();await f.y.protocol.discoveryQueue;
 await f.na.publish(f.b.peerId,await f.issue(f.a,"",2));await tick();await f.y.protocol.discoveryQueue;
 await f.na.publish(f.b.peerId,first);await tick();await f.y.protocol.discoveryQueue;
 assert.ok(f.y.closed);assert.equal((await f.tb.resolve("genesis")).status,"not-found");
});
test("direct names require actual authenticated binding and independently scoped table",async t=>{
 const f=await nameDiscoveryFixture(t);const node=new DiscoveryNode(f.c);t.after(()=>node.close());
 assert.throws(()=>new DirectNameDiscovery(node,f.networkId,{table:f.ta}),/scope mismatch/);
 const table=await openPersistentNameTable({networkId:f.networkId,verifierPeerId:f.c.peerId,provision:true,factory:deviceLedgerStorage().factory,allow:()=>true,clock:f.clock});t.after(()=>table.close());
 const names=new DirectNameDiscovery(node,f.networkId,{table,allowSend:()=>true,allowReceive:()=>true,clock:f.clock});
 const fake={ready:true,closed:false,setDiscoveryHandler(){},sendDiscovery(){throw Error("must not send")}};
 node.attach(f.a.peerId,fake);
 await assert.rejects(names.publish(f.a.peerId,await f.issue(f.c,"genesis",1)),/publication denied/);
 await assert.rejects(node.receive(f.a.peerId,JSON.stringify({v:0,type:"NAME_ADVERTISE",id:randomNonce(),body:{record:await f.issue(f.a,"genesis",1)}})),/reception denied/);
});

async function lookupFixture(t){
 const f=await nameDiscoveryFixture(t);
 const {x,y}=await signedChannelPair(t,f.b,f.c);
 const C=new DiscoveryNode(f.c,{restrictedAdmission:true,allowAdmission:p=>p.peerId===f.b.peerId});
 // Existing B policy in direct fixture permits A only; use independent relay node
 // on both actual authenticated links, retaining B's scoped history.
 f.B.close();const relay=new DiscoveryNode(f.b,{restrictedAdmission:true,allowAdmission:p=>[f.a.peerId,f.c.peerId].includes(p.peerId),restrictedDisclosure:true,allowDisclosure:p=>p.kind==="name"});
 relay.attach(f.c.peerId,x.protocol);C.attach(f.b.peerId,y.protocol);
 const tc=await openPersistentNameTable({networkId:f.networkId,verifierPeerId:f.c.peerId,provision:true,factory:deviceLedgerStorage().factory,allow:()=>true,clock:f.clock});
 let serve=true,query=true;
 const responder=new PinnedNameLookup(relay,f.networkId,{table:f.tb,allowServe:p=>serve&&p.rootPeerId===f.a.peerId&&p.peerId===f.c.peerId,clock:f.clock});
 const requester=new PinnedNameLookup(C,f.networkId,{table:tc,allowQuery:p=>query&&p.rootPeerId===f.a.peerId&&p.peerId===f.b.peerId,clock:f.clock});
 t.after(()=>{relay.close();C.close();tc.close()});
 return {...f,relay,C,rx:x,ry:y,tc,responder,requester,denyServe:()=>{serve=false},denyQuery:()=>{query=false},ask:()=>requester.query(f.b.peerId,f.a.peerId)};
}
test("pinned lookup obtains signed third-party name and withdrawal without direct link",async t=>{
 const f=await lookupFixture(t);await f.tb.observe(await f.issue(f.a,"genesis",1),{rootPeerId:f.a.peerId});
 assert.deepEqual(await f.ask(),{status:"observed",rootPeerId:f.a.peerId});assert.equal((await f.tc.resolve("genesis")).status,"single-candidate");
 await f.tb.observe(await f.issue(f.a,"",2),{rootPeerId:f.a.peerId});
 assert.deepEqual(await f.ask(),{status:"withdrawn",rootPeerId:f.a.peerId});assert.equal((await f.tc.resolve("genesis")).status,"not-found");assert.equal(f.C.links.has(f.a.peerId),false);
});
test("pinned lookup makes missing and policy denied records indistinguishable",async t=>{
 const f=await lookupFixture(t);assert.deepEqual(await f.ask(),{status:"unavailable"});
 await f.tb.observe(await f.issue(f.a,"genesis",1),{rootPeerId:f.a.peerId});f.denyServe();
 assert.deepEqual(await f.ask(),{status:"unavailable"});assert.equal((await f.tc.resolve("genesis")).status,"not-found");
 f.denyQuery();assert.throws(f.ask,/lookup denied/);
});
test("pinned lookup rejects stale response after newer local withdrawal",async t=>{
 const f=await lookupFixture(t);await f.tb.observe(await f.issue(f.a,"genesis",1),{rootPeerId:f.a.peerId});await f.tc.observe(await f.issue(f.a,"",2),{rootPeerId:f.a.peerId});
 await assert.rejects(f.ask(),/Stale name sequence/);await tick();await f.ry.protocol.discoveryQueue;assert.ok(f.ry.closed);assert.equal((await f.tc.resolve("genesis")).status,"not-found");
});
test("pinned lookup rejects unsolicited response",async t=>{
 const f=await lookupFixture(t);f.rx.protocol.sendDiscovery(JSON.stringify({v:0,type:"NAME_RESPONSE",id:randomNonce(),body:{record:await f.issue(f.a,"genesis",1)}}));
 await tick();await f.ry.protocol.discoveryQueue;assert.ok(f.ry.closed);assert.equal((await f.tc.resolve("genesis")).status,"not-found");
});
test("pinned lookup bounds pending work and rejects on detach",async t=>{
 const f=await lookupFixture(t);f.ry.protocol.sendDiscovery=()=>{};
 const requests=Array.from({length:NAME_LOOKUP_LIMITS.pending},()=>f.ask());
 const settled=Promise.all(requests.map(p=>assert.rejects(p,/disconnected/)));
 assert.throws(f.ask,/pending limit/);f.C.detach(f.b.peerId);await settled;
});
test("pinned lookup requires third party root and scoped persistent table",async t=>{
 const f=await lookupFixture(t);
 assert.throws(()=>f.requester.query(f.b.peerId,f.b.peerId),/third-party/);assert.throws(()=>f.requester.query(f.b.peerId,f.c.peerId),/third-party/);
 const node=new DiscoveryNode(f.c);t.after(()=>node.close());assert.throws(()=>new PinnedNameLookup(node,f.networkId,{table:f.tb}),/scope mismatch/);
});

// Test-only diagnostic contract: intervals are local and missing evidence is not zero.
test("handshake diagnostic summary retains only bounded local timing evidence",()=>{
  const trace=(first="hello-sent",second="hello-received")=>({state:"ready",closeReason:"not exported",events:[
    {event:"created",ms:0},{event:"channel-attached",ms:10},
    {event:first,ms:20,peerId:"not exported"},{event:second,ms:30},{event:"authenticated-ready",ms:40}
  ]});
  assert.deepEqual(summarizeTrace(trace()),{usable:true,creationToReadyMs:40,attachToReadyMs:30,firstHelloToReadyMs:20,helloOrder:"sent-first",fallbackWakeups:null});
  assert.equal(summarizeTrace(trace("hello-received","hello-sent")).helloOrder,"received-first");
  const equal=trace();equal.events[3].ms=20;assert.equal(summarizeTrace(equal).helloOrder,"same-ms");
  const missing=trace();missing.events.shift();assert.equal(summarizeTrace(missing).usable,false);
  const duplicate=trace();duplicate.events.splice(3,0,{event:"hello-sent",ms:25});assert.equal(summarizeTrace(duplicate).usable,false);
  const reversed=trace();reversed.events[3].ms=19;assert.equal(summarizeTrace(reversed).usable,false);
  const closed=trace();closed.state="closed";assert.equal(summarizeTrace(closed).usable,false);
  const oversized={state:"ready",events:Array.from({length:33},()=>({event:"ice",ms:0}))};
  assert.equal(summarizeTrace(oversized).usable,false);
  assert.equal(summarizeTrace(null).usable,false);
});
