import test from "node:test";
import assert from "node:assert/strict";
import {createIdentity} from "../src/identity/identity.mjs";
import {DiscoveryNode} from "../src/discovery/node.mjs";
import {createDNA} from "../src/dna/manifest.mjs";
import {DNAReplica} from "../src/dna/replica.mjs";
import {repairLocal} from "../src/cdn/repair.mjs";
function link(a,b){const make=()=>({ready:true,closed:false,setDiscoveryHandler(f){this.handler=f},sendDiscovery(w){queueMicrotask(()=>this.other.handler(w).catch(()=>{}))}});const x=make(),y=make();x.other=y;y.other=x;a.attach(b.identity.peerId,x);b.attach(a.identity.peerId,y)}
async function setup(t){
 const ids=await Promise.all([createIdentity(),createIdentity(),createIdentity()]),nodes=ids.map(i=>new DiscoveryNode(i)),[g,e,n]=nodes;
 const replicas=nodes.map(x=>new DNAReplica(x,{serve:true})),[gr,er,nr]=replicas;
 t.after(()=>nodes.forEach(x=>x.close()));
 link(g,e);link(n,g);link(n,e);
 const bundle=await createDNA(ids[0],[new Uint8Array([1,2,3]),new Uint8Array([4,5,6])]),pin={genesis:ids[0].peerId,networkId:bundle.networkId};
 await gr.install(bundle,pin);await er.replicate(ids[0].peerId,pin);
 const now=Date.now(),obs=ids.map((i,index)=>({id:i.peerId,rttMs:[10,20,5][index],samples:5,observedAt:now,mbps:100,uptime:1,freeBytes:6,consent:true,reachable:true,verified:index<2}));
 return {ids,g,e,n,gr,er,nr,pin,obs,now};
}
test("selected third peer pulls real signed DNA from surviving Eve after Genesis leaves",async t=>{
 const {ids,g,n,nr,pin,obs,now}=await setup(t);g.close();n.detach(ids[0].peerId);
 const result=await repairLocal(nr,obs,{pin,bytes:6,now:()=>now,allow:()=>true});
 assert.equal(result.status,"repaired");assert.equal(result.localVerified,true);assert.equal(result.plan.deficit,1);assert.deepEqual(result.attempts,[{source:ids[1].peerId,outcome:"verified"}]);assert.equal(nr.bundle.chunks.size,2);
 console.log(JSON.stringify({case:"G4-integrated-repair",transport:"simulated",genesisDeparted:true,verifiedChunks:nr.bundle.chunks.size,localVerified:true}));
});
test("corrupt preferred source is rejected and second source succeeds",async t=>{
 const {ids,gr,nr,pin,obs,now}=await setup(t);const key=gr.bundle.chunks.keys().next().value;gr.bundle.chunks.set(key,"AAAA");
 const result=await repairLocal(nr,obs,{pin,bytes:6,now:()=>now,allow:()=>true});
 assert.equal(result.status,"repaired");assert.deepEqual(result.attempts.map(x=>x.outcome),["failed","verified"]);assert.equal(nr.bundle.chunks.size,2);
});
test("opt-out and insufficient byte budget cannot install DNA",async t=>{
 const {nr,pin,obs,now}=await setup(t);
 assert.equal((await repairLocal(nr,obs,{pin,bytes:6,now:()=>now})).status,"not-consented");
 assert.equal((await repairLocal(nr,obs,{pin,bytes:5,now:()=>now,allow:()=>true})).status,"unavailable");assert.equal(nr.bundle,null);
});
test("revocation during manifest retrieval prevents atomic installation",async t=>{
 const {nr,pin,obs,now}=await setup(t);let allowed=true;const original=nr.request.bind(nr);
 nr.request=async(...args)=>{const result=await original(...args);allowed=false;return result};
 const result=await repairLocal(nr,obs,{pin,bytes:6,now:()=>now,allow:()=>allowed});
 assert.equal(result.status,"not-consented");assert.equal(nr.bundle,null);
});
test("incomplete local DNA metadata remains unverified and can be repaired",async t=>{const {nr,pin,obs,now}=await setup(t);nr.bundle={wire:"invalid",chunks:new Map()};const result=await repairLocal(nr,obs,{pin,bytes:6,now:()=>now,allow:()=>true});assert.equal(result.status,"repaired");assert.equal(result.localVerified,true);assert.equal(nr.bundle.pin.networkId,pin.networkId)});
test("revocation during post-copy verification is reported as not consented",async t=>{const {nr,pin,obs,now}=await setup(t);let allowed=true;const replicate=nr.replicate.bind(nr);nr.replicate=async(...args)=>{await replicate(...args);const chunks=nr.bundle.chunks,get=chunks.get.bind(chunks);chunks.get=key=>{allowed=false;return get(key)}};const result=await repairLocal(nr,obs,{pin,bytes:6,now:()=>now,allow:()=>allowed});assert.equal(allowed,false);assert.equal(result.status,"not-consented");assert.equal(result.localVerified,false);assert.deepEqual(result.attempts.map(x=>x.outcome),["failed"])});
