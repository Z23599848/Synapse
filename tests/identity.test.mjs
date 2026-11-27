import {provisionPersistentIdentity,openPersistentIdentity} from "../src/identity/persistent.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {createIdentity,randomNonce,signSignal,verifySignal,ReplayGuard,signedBytes,digest,encode64,decode64} from "../src/identity/identity.mjs";
const now=Date.parse("2026-11-27T00:00:00.000Z");
const a=await createIdentity(), b=await createIdentity(), c=await createIdentity();
const base={role:"offer",sessionId:randomNonce(),senderPeerId:a.peerId,recipientPeerId:b.peerId,issuedAtUtc:new Date(now).toISOString(),expiresAtUtc:new Date(now+60000).toISOString(),nonce:randomNonce(),offerDigest:"",sdp:"v=0\r\nsynthetic only"};
const expected={peerId:a.peerId,localPeerId:b.peerId,role:"offer"};
const wire=await signSignal(a,base,now);
const verify=(w=wire,e=expected,g=new ReplayGuard(),t=now)=>verifySignal(w,e,g,t);
test("local keys are distinct and private key is nonextractable", async()=>{
  assert.notEqual(a.peerId,b.peerId);assert.equal(a.privateKey.extractable,false);
  await assert.rejects(crypto.subtle.exportKey("pkcs8",a.privateKey));
  assert.equal(await digest(decode64(a.spki,91)),a.peerId);
});
test("round trip and digest",async()=>{const v=await verify();assert.deepEqual(v.body,base);assert.equal(v.digest,await digest(signedBytes(base)));});
test("tampered SDP",async()=>{const x=JSON.parse(wire);x.body.sdp+="!";await assert.rejects(verify(JSON.stringify(x)),/signature/);});
test("wrong pinned peer",async()=>{await assert.rejects(verify(wire,{...expected,peerId:c.peerId}));});
test("wrong recipient",async()=>{await assert.rejects(verify(wire,{...expected,localPeerId:c.peerId}));});
test("substituted key",async()=>{const x=JSON.parse(wire);x.spki=c.spki;await assert.rejects(verify(JSON.stringify(x)),/Untrusted key/);});
test("expired signal",async()=>{await assert.rejects(verify(wire,expected,new ReplayGuard(),now+60000),/lifetime/);});
test("future signal",async()=>{await assert.rejects(verify(wire,expected,new ReplayGuard(),now-31000),/lifetime/);});
test("replay",async()=>{const guard=new ReplayGuard();await verify(wire,expected,guard);await assert.rejects(verify(wire,expected,guard),/Replay/);});
test("replay cap fails closed",async()=>{const guard=new ReplayGuard(1);await verify(wire,expected,guard);const another=await signSignal(a,{...base,nonce:randomNonce()},now);await assert.rejects(verify(another,expected,guard),/full/);});
test("oversized wire and body rejected",async()=>{await assert.rejects(verify("x".repeat(65537)),/cap/);await assert.rejects(signSignal(a,{...base,sdp:"x".repeat(65537)},now));});
test("unknown fields rejected",async()=>{const x=JSON.parse(wire);x.body.extra="ignored?";await assert.rejects(verify(JSON.stringify(x)),/fields/);});
test("answer binds exact offer and session",async()=>{const offer=await verify();const answer={...base,role:"answer",senderPeerId:b.peerId,recipientPeerId:a.peerId,nonce:randomNonce(),offerDigest:offer.digest};const w=await signSignal(b,answer,now);const ex={peerId:b.peerId,localPeerId:a.peerId,role:"answer",sessionId:base.sessionId,offerDigest:offer.digest};await verify(w,ex);await assert.rejects(verify(w,{...ex,offerDigest:c.peerId}),/digest/);await assert.rejects(verify(w,{...ex,sessionId:randomNonce()}),/session/);});
test("noncanonical base64 rejected",()=>{assert.throws(()=>decode64("AB",1));assert.equal(encode64(Uint8Array.of(0)),"AA");});

// Test-only storage adapter: real WebCrypto and structuredClone, simulated transaction events.
// Actual IndexedDB serialization/atomicity/durability is a separate Chromium acceptance test.
function identityStorage({strict=true}={}){
 const state={exists:false,record:undefined,opens:0,writes:0,closed:0};
 const factory={open(){
  state.opens++;const req={};
  queueMicrotask(()=>{
   const db={version:1,objectStoreNames:{get length(){return state.exists?1:0},contains:k=>state.exists&&k==="identity"},
    close(){state.closed++},createObjectStore(){state.exists=true},
    transaction(name,mode,opts){
     assert.equal(name,"identity");let aborted=false;
     const tx={durability:strict?opts?.durability:"default",abort(){aborted=true;queueMicrotask(()=>tx.onabort?.())},
      objectStore(){const request=(record,key,write)=>{
       assert.equal(key,"local");const q={};
       queueMicrotask(()=>{
        if(aborted)return;
        if(write){
         assert.equal(mode,"readwrite");assert.equal(opts.durability,"strict");
         if(state.record!==undefined){q.error=new DOMException("duplicate","ConstraintError");q.onerror?.();tx.abort();return}
         state.record=structuredClone(record);state.writes++;q.result=key;
        }else q.result=structuredClone(state.record);
        q.onsuccess?.();if(!aborted)tx.oncomplete?.();
       });return q;
      };return {add:(record,key)=>request(record,key,true),get:key=>request(null,key,false)}}};
     return tx;
    }};
   req.result=db;let aborted=false;req.transaction={abort(){aborted=true;req.error=Error("upgrade aborted")}};
   if(!state.exists)req.onupgradeneeded?.();
   if(aborted){req.onerror?.();return}req.onsuccess?.();
  });return req;
 }};return {state,factory};
}
const allowIdentity=()=>true;
test("persistent identity requires explicit consent before storage access",async()=>{
 const {factory,state}=identityStorage();
 await assert.rejects(provisionPersistentIdentity({factory}),/consent/);
 await assert.rejects(openPersistentIdentity(a.peerId,{factory}),/consent/);
 assert.equal(state.opens,0);
});
test("persistent identity retains nonextractable key and signs after explicit reopen",async()=>{
 const {factory,state}=identityStorage(),opts={factory,allow:allowIdentity};
 const stored=await provisionPersistentIdentity(opts);
 const restored=await openPersistentIdentity(stored.peerId,opts);
 assert.equal(restored.peerId,stored.peerId);assert.equal(restored.spki,stored.spki);
 assert.equal(restored.privateKey.extractable,false);assert.ok(Object.isFrozen(restored));
 await assert.rejects(crypto.subtle.exportKey("pkcs8",restored.privateKey));
 const body={...base,senderPeerId:restored.peerId,nonce:randomNonce()};
 const signed=await signSignal(restored,body,now);
 const verified=await verifySignal(signed,{...expected,peerId:stored.peerId},new ReplayGuard(),now);
 assert.deepEqual(verified.body,body);assert.equal(state.writes,1);assert.equal(state.closed,2);
});
test("missing storage or slot and wrong independent pin never create replacement",async()=>{
 const {factory,state}=identityStorage(),opts={factory,allow:allowIdentity};
 await assert.rejects(openPersistentIdentity(a.peerId,opts),/not provisioned/);
 assert.equal(state.exists,false);assert.equal(state.writes,0);
 const stored=await provisionPersistentIdentity(opts);
 await assert.rejects(openPersistentIdentity(b.peerId,opts),/fingerprint mismatch/);
 await assert.rejects(openPersistentIdentity("invalid",opts));
 state.record=undefined;
 await assert.rejects(openPersistentIdentity(stored.peerId,opts),/missing stored identity/);
 assert.equal(state.writes,1);
});
test("duplicate and concurrent provision do not overwrite committed identity",async()=>{
 const {factory,state}=identityStorage(),opts={factory,allow:allowIdentity};
 const result=await Promise.allSettled([provisionPersistentIdentity(opts),provisionPersistentIdentity(opts)]);
 const winner=result.filter(x=>x.status==="fulfilled"),loser=result.filter(x=>x.status==="rejected");
 assert.equal(winner.length,1);assert.equal(loser.length,1);assert.match(loser[0].reason.message,/already provisioned/);
 await assert.rejects(provisionPersistentIdentity(opts),/already provisioned/);
 assert.equal((await openPersistentIdentity(winner[0].value.peerId,opts)).peerId,winner[0].value.peerId);assert.equal(state.writes,1);
});
test("persistent identity rejects corrupt records and mismatched keys",async()=>{
 const {factory,state}=identityStorage(),opts={factory,allow:allowIdentity};
 const stored=await provisionPersistentIdentity(opts),original=state.record;
 for(const [mutate,pattern] of [
  [r=>({...r,v:2}),/stored identity/],
  [r=>({...r,extra:true}),/stored identity/],
  [r=>({...r,spki:b.spki}),/public key mismatch/],
  [r=>({...r,privateKey:b.privateKey}),/keypair mismatch/],
  [r=>({...r,privateKey:b.publicKey}),/stored identity key/],
  [r=>({...r,publicKey:b.publicKey}),/public key mismatch/]
 ]){state.record=mutate(original);await assert.rejects(openPersistentIdentity(stored.peerId,opts),pattern)}
 state.record=original;assert.equal((await openPersistentIdentity(stored.peerId,opts)).peerId,stored.peerId);assert.equal(state.writes,1);
});
test("consent is rechecked before commit and final handoff",async()=>{
 const {factory,state}=identityStorage();let calls=0;
 await assert.rejects(provisionPersistentIdentity({factory,allow:()=>++calls<4}),/consent/);
 assert.equal(state.writes,0);
 const stored=await provisionPersistentIdentity({factory,allow:allowIdentity});calls=0;
 await assert.rejects(openPersistentIdentity(stored.peerId,{factory,allow:()=>++calls<3}),/consent/);
 assert.equal(state.writes,1);
});
test("strict durability unavailable fails without writing identity",async()=>{
 const {factory,state}=identityStorage({strict:false});
 await assert.rejects(provisionPersistentIdentity({factory,allow:allowIdentity}),/Strict identity storage durability/);
 assert.equal(state.writes,0);
});
test("consent revoked after commit does not erase or replace the slot",async()=>{
 const {factory,state}=identityStorage();
 await assert.rejects(provisionPersistentIdentity({factory,allow:()=>state.writes===0}),/consent/);
 assert.equal(state.writes,1);assert.ok(state.record);
 await assert.rejects(provisionPersistentIdentity({factory,allow:allowIdentity}),/already provisioned/);
 assert.equal(state.writes,1);
});
