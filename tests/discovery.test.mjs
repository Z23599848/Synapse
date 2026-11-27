import test from "node:test";
import assert from "node:assert/strict";
import {createIdentity,randomNonce} from "../src/identity/identity.mjs";
import {signContact,verifyContact,ContactCache} from "../src/discovery/contacts.mjs";
import {DiscoveryNode,DISCOVERY_RESOURCE_LIMITS,DISCOVERY_RATE_LIMITS} from "../src/discovery/node.mjs";
const now=Date.now();
test("signature, expiry, unknown fields and tamper",async()=>{
 const a=await createIdentity(),w=await signContact(a,{seq:1,introduce:true,now});
 assert.equal((await verifyContact(w,now)).body.peerId,a.peerId);
 await assert.rejects(verifyContact(w,now+60000));
 const x=JSON.parse(w);x.body.introduce=false;await assert.rejects(verifyContact(JSON.stringify(x),now),/signature/);
 x.body.extra=1;await assert.rejects(verifyContact(JSON.stringify(x),now),/fields/);
});
test("monotonic sequence, conflict, withdrawal and stale replay",async()=>{
 const a=await createIdentity(),c=new ContactCache(),w=await signContact(a,{seq:1,introduce:true,now});
 await c.ingest(w,now);assert.ok(c.get(a.peerId,now));await c.ingest(w,now);
 await assert.rejects(c.ingest(await signContact(a,{seq:1,introduce:false,now}),now),/Conflicting/);
 await c.ingest(await signContact(a,{seq:2,introduce:false,now}),now);
 assert.equal(c.get(a.peerId,now),null);await assert.rejects(c.ingest(w,now),/Stale/);
});
function connect(a,b){
 const pending=new Set();const make=()=>({ready:true,closed:false,setDiscoveryHandler(f){this.handler=f},sendDiscovery(w){const p=Promise.resolve().then(()=>this.other.handler(w));pending.add(p);p.finally(()=>pending.delete(p)).catch(()=>{});}});
 const x=make(),y=make();x.other=y;y.other=x;a.attach(b.identity.peerId,x);b.attach(a.identity.peerId,y);
 return async()=>{while(pending.size)await Promise.all([...pending])};
}
test("A discovers C through B without an A-C link; withdrawal respected",async t=>{
 const [a,b,c]=await Promise.all([createIdentity(),createIdentity(),createIdentity()]).then(x=>x.map(i=>new DiscoveryNode(i)));t.after(()=>[a,b,c].forEach(n=>n.close()));
 const ab=connect(a,b),bc=connect(b,c);await c.advertise(true);await bc();
 assert.deepEqual(await a.query(b.identity.peerId),[c.identity.peerId]);await ab();assert.equal(a.links.has(c.identity.peerId),false);
 await c.advertise(false);await bc();assert.deepEqual(await a.query(b.identity.peerId),[]);await ab();
});
test("cold start, invalid limits and disconnect",async t=>{
 const a=new DiscoveryNode(await createIdentity()),b=new DiscoveryNode(await createIdentity());t.after(()=>{a.close();b.close()});
 assert.throws(()=>a.query(b.identity.peerId),/bootstrap/);connect(a,b);assert.throws(()=>a.query(b.identity.peerId,17));
 a.detach(b.identity.peerId);assert.throws(()=>a.query(b.identity.peerId),/bootstrap/);
});

test("restricted contact disclosure defaults deny and filters direct advertisements",async t=>{
 const [ia,ib,ic]=await Promise.all([createIdentity(),createIdentity(),createIdentity()]);
 let allow=false;
 const a=new DiscoveryNode(ia,{restrictedDisclosure:true,allowDisclosure:x=>allow&&x.kind==="contact"&&x.subject===ia.peerId&&x.recipient===ib.peerId}),b=new DiscoveryNode(ib),c=new DiscoveryNode(ic);
 t.after(()=>[a,b,c].forEach(n=>n.close()));
 const ab=connect(a,b),ac=connect(a,c);
 await a.advertise(true);await ab();await ac();
 assert.equal(b.cache.get(ia.peerId),null);assert.equal(c.cache.get(ia.peerId),null);
 allow=true;await a.advertise(true);await ab();await ac();
 assert.ok(b.cache.get(ia.peerId));assert.equal(c.cache.get(ia.peerId),null);
 allow=false;await a.advertise(false);await ab();await ac();
 assert.equal(b.cache.get(ia.peerId),null);assert.equal(c.cache.get(ia.peerId),null);
 assert.equal(a.links.get(ib.peerId).contactDisclosed,false);
 assert.equal(c.links.get(ia.peerId).seen.size,0);
});
test("restricted relay discloses contacts only to approved authenticated recipient",async t=>{
 const [ia,ib,ic,id]=await Promise.all(Array.from({length:4},()=>createIdentity()));
 let enabled=false;
 const a=new DiscoveryNode(ia),b=new DiscoveryNode(ib,{restrictedDisclosure:true,allowDisclosure:x=>enabled&&x.kind==="contact"&&x.subject===ic.peerId&&x.recipient===ia.peerId}),c=new DiscoveryNode(ic),d=new DiscoveryNode(id);
 t.after(()=>[a,b,c,d].forEach(n=>n.close()));
 const ab=connect(a,b),bc=connect(b,c),bd=connect(b,d);
 await c.advertise(true);await bc();
 assert.deepEqual(await a.query(ib.peerId),[]);await ab();
 enabled=true;
 assert.deepEqual(await d.query(ib.peerId),[]);await bd();
 assert.deepEqual(await a.query(ib.peerId),[ic.peerId]);await ab();
 enabled=false;
 assert.deepEqual(await a.query(ib.peerId),[]);await ab();
 assert.ok(a.cache.get(ic.peerId),"previously disclosed records cannot be erased remotely");
});
test("restricted disclosure requires literal synchronous approval and fails closed",async t=>{
 const [a,b,c]=await Promise.all([createIdentity(),createIdentity(),createIdentity()]);
 const deny=new DiscoveryNode(a,{restrictedDisclosure:true});
 t.after(()=>deny.close());
 assert.equal(deny.canDisclose("contact",b.peerId,c.peerId),false);
 for(const policy of [()=>1,()=>undefined,()=>Promise.resolve(true),async()=>{throw Error("policy failed")},()=>{throw Error("policy failed")}]){
  const node=new DiscoveryNode(a,{restrictedDisclosure:true,allowDisclosure:policy});
  assert.equal(node.canDisclose("contact",b.peerId,c.peerId),false);node.close();
 }
 assert.throws(()=>new DiscoveryNode(a,{restrictedDisclosure:"yes"}),/policy/);
});

const budgetFrame=(type="NEIGHBOR_QUERY",body={limit:1})=>JSON.stringify({v:0,type,id:randomNonce(),body});
const budgetLink=()=>({ready:true,closed:false,sent:[],setDiscoveryHandler(f){this.handler=f},sendDiscovery(w){this.sent.push(w)}});
async function budgetNode(t,limits,count=3){
 const [local,...ids]=await Promise.all(Array.from({length:count+1},()=>createIdentity()));
 const node=new DiscoveryNode(local,{limits});t.after(()=>node.close());
 return {node,ids:ids.map(i=>i.peerId),attach(id){const link=budgetLink();node.attach(id,link);return link}};
}
test("identity lifetime frame budget survives detach and reconnect",async t=>{
 const {node,ids,attach}=await budgetNode(t,{peerFrames:2});
 const a=attach(ids[0]);await a.handler(budgetFrame());node.detach(ids[0]);
 const b=attach(ids[0]);assert.throws(()=>a.handler(budgetFrame()),/Stale discovery link/);
 await b.handler(budgetFrame());await assert.rejects(b.handler(budgetFrame()),/lifetime budget/);
 node.detach(ids[0]);assert.throws(()=>attach(ids[0]),/lifetime budget/);
 await attach(ids[1]).handler(budgetFrame());
 assert.equal(node.resourceStats().frames,3);assert.equal(node.resourceStats().identities,2);
});
test("global discovery frame budget covers every message class across identities",async t=>{
 const {node,ids,attach}=await budgetNode(t,{totalFrames:3});let calls=0;
 node.dna={receive:async()=>{calls++},close(){}};
 node.introductions={receive:async()=>{calls++},close(){}};
 node.routeDiscovery={receive:async()=>{calls++},detach(){},close(){}};
 const a=attach(ids[0]),b=attach(ids[1]);
 await a.handler(budgetFrame("DNA_GET",{}));await b.handler(budgetFrame("INTRO_SIGNAL",{}));await a.handler(budgetFrame("ROUTE_RESPONSE",{}));
 await assert.rejects(b.handler(budgetFrame("DNA_RESULT",{})),/lifetime budget/);
 assert.throws(()=>attach(ids[2]),/lifetime budget/);assert.equal(calls,3);
 assert.deepEqual(Object.keys(node.resourceStats()).sort(),["bytes","frames","identities","inFlight"]);
});
test("byte budgets use UTF-8 and malformed frames consume admitted work",async t=>{
 const {node,ids,attach}=await budgetNode(t,{peerBytes:12,totalBytes:14});
 const a=attach(ids[0]),b=attach(ids[1]);
 const malformed="😀😀";await assert.rejects(a.handler(malformed),SyntaxError);
 assert.equal(node.resourceStats().bytes,8);
 await assert.rejects(a.handler("😀😀"),/byte budget/);
 await assert.rejects(a.handler("x".repeat(3001)),/frame cap/);
 await assert.rejects(b.handler("😀😀"),/byte budget/);
 await assert.rejects(b.handler("😀"),SyntaxError);
 assert.deepEqual(node.resourceStats(),{identities:2,frames:2,bytes:12,inFlight:0});
});
test("distinct identity history is bounded without eviction",async t=>{
 const {node,ids,attach}=await budgetNode(t,{identities:2});
 const failed=budgetLink();failed.setDiscoveryHandler=()=>{throw Error("fixture rejected")};
 assert.throws(()=>node.attach(ids[0],failed),/fixture rejected/);
 assert.equal(node.resourceStats().identities,0);
 attach(ids[0]);node.detach(ids[0]);attach(ids[1]);node.detach(ids[1]);
 assert.throws(()=>attach(ids[2]),/history full/);
 attach(ids[0]);assert.equal(node.resourceStats().identities,2);
});
test("aggregate and per-identity in-flight limits release on success and failure",async t=>{
 const {node,ids,attach}=await budgetNode(t,{peerInFlight:1,totalInFlight:2});
 const [a,b,c]=ids.map(attach);const pending=[];
 node.dna={receive:()=>new Promise((resolve,reject)=>pending.push({resolve,reject})),close(){}};
 const frame=()=>budgetFrame("DNA_GET",{});
 const p=a.handler(frame()),q=b.handler(frame());const rejected=assert.rejects(q,/fixture failure/);
 assert.equal(node.resourceStats().inFlight,2);
 await assert.rejects(a.handler(frame()),/concurrency budget/);await assert.rejects(c.handler(frame()),/concurrency budget/);
 node.detach(ids[0]);const again=attach(ids[0]);await assert.rejects(again.handler(frame()),/concurrency budget/);
 pending[0].resolve();await p;pending[1].reject(Error("fixture failure"));await rejected;
 assert.equal(node.resourceStats().inFlight,0);
 const next=c.handler(frame());pending[2].resolve();await next;
 assert.equal(node.resourceStats().frames,3);assert.equal(node.resourceStats().inFlight,0);
});
test("local resource overrides can only tighten fixed limits",async()=>{
 const i=await createIdentity();
 for(const limits of [null,[],{peerFrames:0},{totalFrames:2049},{peerBytes:Infinity},{identities:1.5},{unknown:1}]){
  assert.throws(()=>new DiscoveryNode(i,{limits}),/resource limit/);
 }
 assert.ok(Object.isFrozen(DISCOVERY_RESOURCE_LIMITS));
 const n=new DiscoveryNode(i,{limits:{identities:1}});assert.ok(Object.isFrozen(n.resourceStats()));n.close();
});

async function rateNode(t,rate,limits={}){
 const [local,...peers]=await Promise.all(Array.from({length:4},()=>createIdentity()));
 const node=new DiscoveryNode(local,{rate,limits});t.after(()=>node.close());
 return {node,ids:peers.map(p=>p.peerId),attach(id){const l=budgetLink();node.attach(id,l);return l}};
}
test("rate burst and refill are bounded by monotonic time and retained across reconnects",async t=>{
 let now=1000;
 const {node,ids,attach}=await rateNode(t,{clock:()=>now,peerBurst:2,peerPerSecond:2,sharedBurst:4,sharedPerSecond:4});
 const a=attach(ids[0]);await a.handler(budgetFrame());await a.handler(budgetFrame());
 await assert.rejects(a.handler(budgetFrame()),/rate budget/);
 node.detach(ids[0]);const b=attach(ids[0]);
 await assert.rejects(b.handler(budgetFrame()),/rate budget/);
 now+=499;await assert.rejects(b.handler(budgetFrame()),/rate budget/);
 now++;await b.handler(budgetFrame());
 assert.equal(node.resourceStats().frames,3);assert.deepEqual(node.rateStats(),{enabled:true,denied:3});
});
test("shared rate pool bounds multiple identities, refills without creating extra burst",async t=>{
 let now=0;
 const {node,ids,attach}=await rateNode(t,{clock:()=>now,peerBurst:2,sharedBurst:2,sharedPerSecond:1});
 const [a,b,c]=ids.map(attach);
 await a.handler(budgetFrame());await b.handler(budgetFrame());
 await assert.rejects(c.handler(budgetFrame()),/rate budget/);
 now=100000;await c.handler(budgetFrame());await a.handler(budgetFrame());
 await assert.rejects(b.handler(budgetFrame()),/rate budget/);
 assert.equal(node.resourceStats().frames,4);
});
test("invalid or regressing rate clock never replenishes consumed tokens",async t=>{
 let now=1000;
 const {node,ids,attach}=await rateNode(t,{clock:()=>now,peerBurst:1,peerPerSecond:1});
 const a=attach(ids[0]);await a.handler(budgetFrame());
 now=999;await assert.rejects(a.handler(budgetFrame()),/regressing/);
 now=NaN;await assert.rejects(a.handler(budgetFrame()),/clock/);
 now=1000;await assert.rejects(a.handler(budgetFrame()),/rate budget/);
 now=2000;await a.handler(budgetFrame());assert.equal(node.resourceStats().frames,2);
});
test("rate budget counts malformed admitted frames but cannot override lifetime and byte caps",async t=>{
 let now=0;
 const {node,ids,attach}=await rateNode(t,{clock:()=>now,peerBurst:1,peerPerSecond:1},{peerFrames:2,peerBytes:6});
 const a=attach(ids[0]);await assert.rejects(a.handler("bad"),SyntaxError);
 await assert.rejects(a.handler("bad"),/rate budget/);
 now=1000;await assert.rejects(a.handler("xxxx"),/byte budget/);
 await assert.rejects(a.handler("bad"),SyntaxError);
 now=2000;await assert.rejects(a.handler("x"),/lifetime budget/);
 assert.deepEqual(node.resourceStats(),{identities:1,frames:2,bytes:6,inFlight:0});
 assert.deepEqual(node.rateStats(),{enabled:true,denied:1});
});
test("rate denial neither reserves in-flight work nor replaces concurrency limits",async t=>{
 let now=0;
 const {node,ids,attach}=await rateNode(t,{clock:()=>now,peerBurst:2,sharedBurst:2},{totalInFlight:1});
 const a=attach(ids[0]),b=attach(ids[1]);let finish;
 node.dna={receive:()=>new Promise(resolve=>{finish=resolve}),close(){}};
 const p=a.handler(budgetFrame("DNA_GET",{}));
 await assert.rejects(b.handler(budgetFrame()),/concurrency budget/);
 finish();await p;await b.handler(budgetFrame());
 await assert.rejects(a.handler(budgetFrame()),/rate budget/);
 assert.equal(node.resourceStats().inFlight,0);assert.equal(node.resourceStats().frames,2);
});
test("rate configuration is local, bounded, optional and reserved class needs admission",async()=>{
 const i=await createIdentity(),p=await createIdentity();
 for(const rate of [false,[],{peerBurst:0},{sharedBurst:17},{peerPerSecond:Infinity},{reservedPeers:[p.peerId]},{unknown:1},{clock:()=>-1}]){
  assert.throws(()=>new DiscoveryNode(i,{rate}),/rate|admission/);
 }
 assert.ok(Object.isFrozen(DISCOVERY_RATE_LIMITS));
 const n=new DiscoveryNode(i);assert.deepEqual(n.rateStats(),{enabled:false,denied:0});n.close();
 const x=new DiscoveryNode(i,{rate:{}});assert.ok(Object.isFrozen(x.rateStats()));x.close();
});
