import test from "node:test";
import assert from "node:assert/strict";
import {createIdentity} from "../src/identity/identity.mjs";
import {createPersistentDNA,createDNA} from "../src/dna/manifest.mjs";
import {signContact} from "../src/discovery/contacts.mjs";
import {exportRecovery,importRecovery,prepareManualReturn,RETURN_LIMITS} from "../src/discovery/returning.mjs";
const now=Date.now(), genesis=await createIdentity(), bootstrap=await createIdentity(), unrelated=await createIdentity();
const dna=await createPersistentDNA(genesis,[new Uint8Array([1,2,3])],now);
const trust={pin:{genesis:genesis.peerId,networkId:dna.networkId},bootstrapPeerId:bootstrap.peerId};
const opts={allow:()=>true,isRevoked:()=>false,now};
const contact=await signContact(bootstrap,{seq:1,introduce:true,now});
const wire=await exportRecovery(dna,contact,trust,opts);
class PC extends EventTarget{
 iceGatheringState="complete";connectionState="new";close(){this.connectionState="closed"}
}
test("portable recovery verifies public DNA and independently pinned bootstrap",async()=>{
 const x=await importRecovery(wire,trust,opts);assert.equal(x.bundle.chunks.size,1);
 assert.equal(x.bootstrapPeerId,bootstrap.peerId);assert.equal(x.bundle.pin.networkId,dna.networkId);
 assert.deepEqual(Object.keys(JSON.parse(wire)).sort(),["contact","dna","v"]);
});
test("return prepares fresh identity and transport without claiming reachability",async t=>{
 const a=await prepareManualReturn(wire,trust,{...opts,pcFactory:()=>new PC()});
 const b=await prepareManualReturn(wire,trust,{...opts,pcFactory:()=>new PC()});
 t.after(()=>{a.peer.close();b.peer.close()});
 assert.notEqual(a.identity.peerId,b.identity.peerId);assert.equal(a.peer.peerId,bootstrap.peerId);
 assert.equal(a.peer.state,"new");assert.equal(a.requiresManualSignaling,true);assert.throws(()=>a.peer.ping(),/Not authenticated/);
});
test("expired, revoked and mismatched bootstrap rejected before transport creation",async()=>{
 let created=0;const pcFactory=()=>{created++;return new PC()};
 await assert.rejects(prepareManualReturn(wire,trust,{...opts,now:now+60000,pcFactory}),/Expired/);
 await assert.rejects(prepareManualReturn(wire,trust,{...opts,isRevoked:()=>true,pcFactory}),/revoked/);
 await assert.rejects(prepareManualReturn(wire,{...trust,bootstrapPeerId:unrelated.peerId},{...opts,pcFactory}),/Untrusted/);
 assert.equal(created,0);
});
test("withdrawal, untrusted DNA, tampering and oversized imports fail closed",async()=>{
 const withdrawn=await signContact(bootstrap,{seq:2,introduce:false,now});
 await assert.rejects(exportRecovery(dna,withdrawn,trust,opts),/withdrawn/);
 await assert.rejects(importRecovery(wire,{...trust,pin:{...trust.pin,networkId:unrelated.peerId}},opts),/network/);
 const x=JSON.parse(wire),c=JSON.parse(x.contact);c.body.seq++;x.contact=JSON.stringify(c);
 await assert.rejects(importRecovery(JSON.stringify(x),trust,opts),/signature/);
 await assert.rejects(importRecovery("x".repeat(RETURN_LIMITS.wire+1),trust,opts),/limit/);
 await assert.rejects(importRecovery(JSON.stringify({...JSON.parse(wire),sdp:"not allowed"}),trust,opts),/format/);
});
test("explicit consent and local revocation policy required on export and import",async()=>{
 await assert.rejects(exportRecovery(dna,contact,trust),/consent/);
 await assert.rejects(importRecovery(wire,trust),/consent/);
 await assert.rejects(importRecovery(wire,trust,{allow:()=>true,now}),/revocation/);
 let checks=0;await assert.rejects(importRecovery(wire,trust,{...opts,allow:()=>++checks===1}),/consent/);
});

test("recovery export and import reject expiry during asynchronous verification",async()=>{
 const advancing=(reads)=>{let n=0;return ()=>++n<=reads?now:now+60000};
 const live={allow:()=>true,isRevoked:()=>false};
 await assert.rejects(exportRecovery(dna,contact,trust,{...live,clock:advancing(1)}),/Expired/);
 await assert.rejects(importRecovery(wire,trust,{...live,clock:advancing(2)}),/Expired/);
});
test("legacy DNA expiring during recovery verification cannot escape final boundary",async()=>{
 const legacy=await createDNA(genesis,[new Uint8Array([4,5,6])],now-300000+1);
 const t={...trust,pin:{...trust.pin,networkId:legacy.networkId}};
 const w=await exportRecovery(legacy,contact,t,opts);
 let n=0;const clock=()=>++n===1?now:now+1;
 await assert.rejects(importRecovery(w,t,{allow:()=>true,isRevoked:()=>false,clock}),/Expired DNA/);
});
test("recovery rejects invalid or regressing clock",async()=>{
 await assert.rejects(importRecovery(wire,trust,{allow:()=>true,isRevoked:()=>false,clock:()=>NaN}),/clock/);
 let n=0;
 await assert.rejects(exportRecovery(dna,contact,trust,{allow:()=>true,isRevoked:()=>false,clock:()=>++n===1?now:now-1}),/regressing/);
});
test("revocation observed after DNA or contact verification prevents handoff",async()=>{
 for(const run of [o=>exportRecovery(dna,contact,trust,o),o=>importRecovery(wire,trust,o),o=>prepareManualReturn(wire,trust,o)]){
  let checks=0;await assert.rejects(run({...opts,isRevoked:()=>++checks>1,pcFactory:()=>{throw Error("must not allocate")}}),/revoked/);
 }
});
test("transport allocation rechecks consent, expiry and revocation and closes candidate",async()=>{
 for(const reason of ["consent","expiry","revocation"]){
  let allowed=true,revoked=false,time=now,pc;
  const pcFactory=()=>{pc=new PC();if(reason==="consent")allowed=false;if(reason==="expiry")time+=60000;if(reason==="revocation")revoked=true;return pc};
  await assert.rejects(prepareManualReturn(wire,trust,{allow:()=>allowed,isRevoked:()=>revoked,clock:()=>time,pcFactory}),/consent|Expired|revoked/);
  assert.ok(pc);assert.equal(pc.connectionState,"closed");
 }
});
test("export snapshots manifest and chunk map before asynchronous validation",async()=>{
 const mutable={wire:dna.wire,chunks:new Map(dna.chunks)};
 const result=exportRecovery(mutable,contact,trust,opts);mutable.wire="invalid";mutable.chunks.clear();
 const recovered=await importRecovery(await result,trust,opts);assert.equal(recovered.bundle.wire,dna.wire);assert.equal(recovered.bundle.chunks.size,1);
});
test("live default recovery clock works without deterministic override",async t=>{
 const fresh=await signContact(bootstrap,{seq:2,introduce:true});
 const live={allow:()=>true,isRevoked:()=>false};
 const w=await exportRecovery(dna,fresh,trust,live);
 const x=await prepareManualReturn(w,trust,{...live,pcFactory:()=>new PC()});t.after(()=>x.peer.close());
 assert.equal(x.peer.state,"new");assert.equal(x.peer.peerId,bootstrap.peerId);
});
