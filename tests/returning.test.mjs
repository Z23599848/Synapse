import test from "node:test";
import assert from "node:assert/strict";
import {createIdentity} from "../src/identity/identity.mjs";
import {createPersistentDNA} from "../src/dna/manifest.mjs";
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
