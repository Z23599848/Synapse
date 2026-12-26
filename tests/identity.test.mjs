import {deviceLedgerStorage} from "./support/strict-scope-storage.mjs";
import {createDeviceAuthorizedPeer} from "../src/transport/device-authorization.mjs";
import {PeerLab} from "../src/transport/session.mjs";
import {issueNameRecord,verifyNameRecord,ScopedNameTable,NAME_LIMITS,openPersistentNameTable} from "../src/identity/names.mjs";
import {issueDeviceAuthorization,verifyDeviceAuthorization,prepareDeviceVerifier,proveDeviceAuthorization,DEVICE_LIMITS,issueDeviceWithdrawal,openPersistentDeviceLedger,DEVICE_LEDGER_LIMITS} from "../src/identity/delegation.mjs";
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
test("bounded base64 encoding handles chunk boundaries, offset views and large inputs",()=>{
  assert.equal(encode64(new Uint8Array(0)),"");
  assert.equal(encode64(new ArrayBuffer(0)),"");
  assert.equal(encode64(Uint8Array.of(0,1,2)),"AAEC");
  const raw=new Uint8Array([99,99,0,1,2,99]);
  const view=new Uint8Array(raw.buffer,2,3);
  assert.equal(encode64(view),"AAEC");
  for(const size of [4095,4096,4097,8192]){
    const buf=new Uint8Array(size);
    for(let i=0;i<size;i++) buf[i]=i%251;
    const enc=encode64(buf);
    assert.equal(enc,Buffer.from(buf).toString("base64url"));
    assert.equal(encode64(buf.buffer),enc);
  }
  const large=new Uint8Array(1048576);
  for(let i=0;i<large.length;i++) large[i]=(i*7)%256;
  const largeEnc=encode64(large);
  assert.equal(largeEnc,Buffer.from(large).toString("base64url"));
  assert.equal(largeEnc.length,Math.ceil(large.length*4/3));
  assert.equal(encode64(view.buffer.slice(2,5)),"AAEC");
  assert.equal(encode64(Buffer.from(view)),"AAEC");
  assert.equal(encode64(Uint8Array.of(251,255)),"-_8");
});
test("chunked encoder preserves original conversion for typed-array subclasses",()=>{
  class AlteredView extends Uint8Array {
    subarray(){return Uint8Array.of(255)}
  }
  assert.equal(encode64(new AlteredView([0,1,2])),"AAEC");
});
test("bounded base64 decoder enforces 256-char identity limit, canonical alphabet and exact byte sizes",()=>{
  for (const bad of [null, undefined, 123, true, {}, [], Uint8Array.of(1, 2)]) {
    assert.throws(() => decode64(bad), /Invalid base64url/);
  }
  assert.throws(() => decode64(""), /Invalid base64url/);
  const valid256 = "A".repeat(256);
  assert.doesNotThrow(() => decode64(valid256));
  assert.equal(decode64(valid256).length, 192);
  assert.throws(() => decode64("A".repeat(257)), /Invalid base64url/);
  for (const invalidChar of ["AA+B", "AA/B", "AA==", "AA B", "AA\nB", "AA_B!"]) {
    assert.throws(() => decode64(invalidChar), /Invalid base64url/);
  }
  assert.throws(() => decode64("AB"), /Noncanonical base64url/);
  const valid16 = encode64(new Uint8Array(16));
  assert.throws(() => decode64(valid16, 15), /Noncanonical base64url/);
  assert.throws(() => decode64(valid16, 17), /Noncanonical base64url/);
  assert.throws(() => decode64(valid16, 32), /Noncanonical base64url/);
  for (const targetSize of [16, 32, 64, 91]) {
    // Fixed deterministic vector to maximize repeatability across test runs
    const bytes = Uint8Array.from({ length: targetSize }, (_, i) => (i * 17 + 43) % 256);
    const encoded = encode64(bytes);
    const decoded = decode64(encoded, targetSize);
    assert.deepEqual(decoded, bytes);
    assert.equal(decoded.length, targetSize);
  }
  const sample = new Uint8Array([1, 2, 3, 4, 5, 254, 255]);
  const decodedSample = decode64(encode64(sample));
  assert.deepEqual(decodedSample, sample);
});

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

const delegationScope="device-auth";
async function delegationFixture(){
 const [root,device,verifier,replacement]=await Promise.all(Array.from({length:4},()=>createIdentity()));
 let time=Date.now();
 const clock=()=>time,allow=()=>true;
 const options={rootPeerId:root.peerId,scope:delegationScope,verifierPeerId:verifier.peerId,clock,allow};
 const issue=(identity=device,extra={})=>issueDeviceAuthorization(root,{deviceSpki:identity.spki,scope:delegationScope,clock,allow,...extra});
 const certificate=await issue();
 return {root,device,verifier,replacement,options,certificate,issue,advance:ms=>{time+=ms}};
}
test("independently pinned root authorizes device with fresh proof of possession",async()=>{
 const {root,device,options,certificate}=await delegationFixture();
 const verified=await verifyDeviceAuthorization(certificate,options);
 assert.equal(verified.body.root,root.peerId);assert.equal(verified.body.device,device.peerId);assert.ok(Object.isFrozen(verified.body));
 const v=await prepareDeviceVerifier(certificate,options);
 const proof=await proveDeviceAuthorization(device,certificate,v.challenge,options);
 const accepted=await v.verify(proof);
 assert.equal(accepted.root,root.peerId);assert.equal(accepted.device,device.peerId);assert.equal(accepted.certificateHash,verified.hash);
 assert.equal(accepted.scope,delegationScope);assert.equal(accepted.seq,1);
 await assert.rejects(v.verify(proof),/already used/);
});
test("device certificate rejects substituted root, device key, scope and tampering",async()=>{
 const {root,replacement,options,certificate}=await delegationFixture();
 await assert.rejects(verifyDeviceAuthorization(certificate,{...options,rootPeerId:replacement.peerId}),/Unexpected root/);
 await assert.rejects(verifyDeviceAuthorization(certificate,{...options,scope:"profile-sign"}),/scope/);
 for(const [change,pattern] of [
  [e=>{e.rootSpki=replacement.spki},/fingerprint mismatch/],
  [e=>{e.body.deviceSpki=replacement.spki},/fingerprint mismatch/],
  [e=>{e.body.seq=2},/signature/],
  [e=>{e.body.extra=1},/fields/],
  [e=>{e.extra=1},/certificate/]
 ]){const e=JSON.parse(certificate);change(e);await assert.rejects(verifyDeviceAuthorization(JSON.stringify(e),options),pattern)}
 await assert.rejects(issueDeviceAuthorization(root,{deviceSpki:root.spki,scope:delegationScope,allow:()=>true}),/distinct/);
 await assert.rejects(verifyDeviceAuthorization("x".repeat(DEVICE_LIMITS.certificateWire+1),options),/wire limit/);
});
test("proof binds exact device, certificate, scope, verifier and fresh challenge",async()=>{
 const {device,replacement,options,certificate,issue}=await delegationFixture();
 const a=await prepareDeviceVerifier(certificate,options),b=await prepareDeviceVerifier(certificate,options);
 await assert.rejects(proveDeviceAuthorization(replacement,certificate,a.challenge,options),/Wrong device/);
 await assert.rejects(proveDeviceAuthorization({...device,privateKey:replacement.privateKey},certificate,a.challenge,options),/keypair/);
 await assert.rejects(proveDeviceAuthorization(device,certificate,a.challenge,{...options,verifierPeerId:replacement.peerId}),/binding/);
 const renewed=await issue(device,{seq:2});
 await assert.rejects(proveDeviceAuthorization(device,renewed,a.challenge,options),/binding/);
 const proof=await proveDeviceAuthorization(device,certificate,a.challenge,options);
 await assert.rejects(b.verify(proof),/binding/);
 await assert.rejects(b.verify(proof),/already used/);
 assert.equal((await a.verify(proof)).device,device.peerId);
});
test("one-shot verifier consumes challenge before asynchronous verification, including invalid attempts",async()=>{
 const {device,options,certificate}=await delegationFixture();
 const a=await prepareDeviceVerifier(certificate,options),proof=await proveDeviceAuthorization(device,certificate,a.challenge,options);
 const results=await Promise.allSettled([a.verify(proof),a.verify(proof)]);
 assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
 assert.match(results.find(x=>x.status==="rejected").reason.message,/already used/);
 const b=await prepareDeviceVerifier(certificate,options),p=JSON.parse(await proveDeviceAuthorization(device,certificate,b.challenge,options));
 p.signature=encode64(new Uint8Array(64));
 await assert.rejects(b.verify(JSON.stringify(p)),/signature/);await assert.rejects(b.verify(JSON.stringify(p)),/already used/);
});
test("expired certificates and challenges, future timestamps and clock rollback fail closed",async()=>{
 const {device,options,certificate,issue,advance}=await delegationFixture();
 await assert.rejects(verifyDeviceAuthorization(certificate,{...options,clock:()=>options.clock()-6000}),/lifetime/);
 const a=await prepareDeviceVerifier(certificate,options),proof=await proveDeviceAuthorization(device,certificate,a.challenge,options);
 advance(DEVICE_LIMITS.challengeMs);await assert.rejects(a.verify(proof),/lifetime/);
 await assert.rejects(proveDeviceAuthorization(device,certificate,a.challenge,options),/lifetime/);
 const short=await issue(device,{ttlMs:1000});
 const b=await prepareDeviceVerifier(short,options),shortProof=await proveDeviceAuthorization(device,short,b.challenge,options);
 assert.equal(JSON.parse(b.challenge).expires,JSON.parse(short).body.expires);
 advance(-1);await assert.rejects(b.verify(shortProof),/regressing/);
 advance(DEVICE_LIMITS.certificateMs+1000);await assert.rejects(verifyDeviceAuthorization(certificate,options),/lifetime/);
});
test("explicit consent is required and rechecked at certificate and proof handoff",async()=>{
 const {root,device,options,certificate}=await delegationFixture();
 await assert.rejects(issueDeviceAuthorization(root,{deviceSpki:device.spki,scope:delegationScope}),/consent/);
 await assert.rejects(verifyDeviceAuthorization(certificate,{...options,allow:()=>Promise.resolve(true)}),/consent/);
 let calls=0;
 await assert.rejects(verifyDeviceAuthorization(certificate,{...options,allow:()=>++calls<2}),/consent/);
 const v=await prepareDeviceVerifier(certificate,options);
 calls=0;await assert.rejects(proveDeviceAuthorization(device,certificate,v.challenge,{...options,allow:()=>++calls<4}),/consent/);
 let enabled=true;const w=await prepareDeviceVerifier(certificate,{...options,allow:()=>enabled});
 const proof=await proveDeviceAuthorization(device,certificate,w.challenge,options);enabled=false;
 await assert.rejects(w.verify(proof),/consent/);enabled=true;await assert.rejects(w.verify(proof),/already used/);
});
test("replacement device retains root identity without copying original device private key",async()=>{
 const {root,device,replacement,options,certificate,issue}=await delegationFixture();
 const newCert=await issue(replacement,{seq:2}),v=await prepareDeviceVerifier(newCert,options);
 await assert.rejects(proveDeviceAuthorization(device,newCert,v.challenge,options),/Wrong device/);
 const accepted=await v.verify(await proveDeviceAuthorization(replacement,newCert,v.challenge,options));
 assert.equal(accepted.root,root.peerId);assert.equal(accepted.device,replacement.peerId);assert.notEqual(accepted.device,device.peerId);
 assert.equal(accepted.seq,2);
 // Issuing a second certificate does not revoke the old one in this increment.
 assert.equal((await verifyDeviceAuthorization(certificate,options)).body.device,device.peerId);
});
test("device authorization validates configuration and bounds all wire envelopes",async()=>{
 const {device,options,certificate,issue}=await delegationFixture();
 for(const extra of [{seq:0},{seq:1.5},{ttlMs:0},{ttlMs:DEVICE_LIMITS.certificateMs+1},{scope:"unknown"}])await assert.rejects(issue(device,extra));
 await assert.rejects(verifyDeviceAuthorization(certificate,{...options,clock:()=>NaN}),/clock/);
 const v=await prepareDeviceVerifier(certificate,options);
 await assert.rejects(proveDeviceAuthorization(device,certificate,"x".repeat(DEVICE_LIMITS.challengeWire+1),options),/wire limit/);
 await assert.rejects(v.verify("x".repeat(DEVICE_LIMITS.proofWire+1)),/wire limit/);
});

// Simulated strict transactions; actual IndexedDB concurrency is a separate browser gate.

async function ledgerFixture(t){
 const f=await delegationFixture(),{factory,state}=deviceLedgerStorage();
 const config={rootPeerId:f.root.peerId,verifierPeerId:f.verifier.peerId,factory,allow:()=>true};
 const open=provision=>openPersistentDeviceLedger({...config,provision});
 const ledger=await open(true);t.after(()=>ledger.close());
 const withdraw=(seq,extra={})=>issueDeviceWithdrawal(f.root,{devicePeerId:f.device.peerId,scope:delegationScope,seq,allow:()=>true,clock:f.options.clock,...extra});
 return {...f,factory,state,config,open,ledger,withdraw};
}
test("device ledger requires explicit provision and exact observed authorization",async t=>{
 const f=await ledgerFixture(t);
 await assert.rejects(f.open(true),/already provisioned/);
 await assert.rejects(f.ledger.assertCurrent(f.certificate,f.options),/not current/);
 await assert.rejects(prepareDeviceVerifier(f.certificate,{...f.options,ledger:f.ledger}),/not current/);
 await f.ledger.observeAuthorization(f.certificate,f.options);
 assert.equal((await f.ledger.assertCurrent(f.certificate,f.options)).body.device,f.device.peerId);
 await f.ledger.observeAuthorization(f.certificate,f.options);
 const v=await prepareDeviceVerifier(f.certificate,{...f.options,ledger:f.ledger});
 assert.equal((await v.verify(await proveDeviceAuthorization(f.device,f.certificate,v.challenge,f.options))).device,f.device.peerId);
});
test("signed withdrawal survives expiry and reopen, and higher authorization explicitly reauthorizes",async t=>{
 const f=await ledgerFixture(t);
 await f.ledger.observeAuthorization(f.certificate,f.options);
 const w=await f.withdraw(2);
 await f.ledger.observeWithdrawal(w,f.options);await f.ledger.observeWithdrawal(w,f.options);
 await assert.rejects(f.ledger.observeAuthorization(f.certificate,f.options),/Stale/);
 f.ledger.close();f.advance(DEVICE_LIMITS.certificateMs+1);
 const l=await f.open(false);t.after(()=>l.close());
 const stale=await f.issue(f.device,{seq:1});
 await assert.rejects(l.observeAuthorization(stale,f.options),/Stale/);
 const equal=await f.issue(f.device,{seq:2});
 await assert.rejects(l.observeAuthorization(equal,f.options),/Conflicting/);
 const higher=await f.issue(f.device,{seq:3});
 await assert.rejects(l.assertCurrent(higher,f.options),/not current/);
 await l.observeAuthorization(higher,f.options);assert.equal((await l.assertCurrent(higher,f.options)).body.seq,3);
 await assert.rejects(l.observeWithdrawal(w,f.options),/Stale/);
});
test("withdrawal rejects tamper, wrong root and scope; no unauthorized update",async t=>{
 const f=await ledgerFixture(t);await f.ledger.observeAuthorization(f.certificate,f.options);
 const w=await f.withdraw(2),before=f.state.writes;
 const changed=JSON.parse(w);changed.body.seq=3;
 await assert.rejects(f.ledger.observeWithdrawal(JSON.stringify(changed),f.options),/signature/);
 await assert.rejects(f.ledger.observeWithdrawal(w,{...f.options,scope:"profile-sign"}),/scope/);
 const wrong=await issueDeviceWithdrawal(f.replacement,{devicePeerId:f.device.peerId,scope:delegationScope,seq:2,allow:()=>true,clock:f.options.clock});
 await assert.rejects(f.ledger.observeWithdrawal(wrong,f.options),/root/);
 await assert.rejects(f.ledger.observeWithdrawal(w,{...f.options,allow:()=>false}),/consent/);
 assert.equal(f.state.writes,before);await f.ledger.assertCurrent(f.certificate,f.options);
});
test("device ledger rejects revocation observed between challenge and proof",async t=>{
 const f=await ledgerFixture(t);await f.ledger.observeAuthorization(f.certificate,f.options);
 const v=await prepareDeviceVerifier(f.certificate,{...f.options,ledger:f.ledger});
 const proof=await proveDeviceAuthorization(f.device,f.certificate,v.challenge,f.options);
 const other=await f.open(false);t.after(()=>other.close());
 await other.observeWithdrawal(await f.withdraw(2),f.options);
 await assert.rejects(v.verify(proof),/Stale/);
 await assert.rejects(v.verify(proof),/already used/);
 await assert.rejects(prepareDeviceVerifier(f.certificate,{...f.options,ledger:f.ledger}),/Stale/);
});
test("concurrent ledger handles cannot overwrite withdrawal with lower or conflicting authorization",async t=>{
 const f=await ledgerFixture(t);await f.ledger.observeAuthorization(f.certificate,f.options);
 const l=await f.open(false);t.after(()=>l.close());
 const w=await f.withdraw(2),c=await f.issue(f.device,{seq:2});
 const results=await Promise.allSettled([f.ledger.observeWithdrawal(w,f.options),l.observeAuthorization(c,f.options)]);
 assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
 assert.match(results.find(x=>x.status==="rejected").reason.message,/Conflicting/);
 const winner=results[0].status==="fulfilled";
 if(winner)await assert.rejects(l.assertCurrent(c,f.options),/Conflicting/);
 else assert.equal((await f.ledger.assertCurrent(c,f.options)).body.seq,2);
});
test("device ledger isolates scope and verifier, rejects missing corrupt state and rollback",async t=>{
 const f=await ledgerFixture(t);
 const missing=deviceLedgerStorage();
 await assert.rejects(openPersistentDeviceLedger({...f.config,factory:missing.factory}),/not provisioned/);
 await f.ledger.observeAuthorization(f.certificate,f.options);
 const profile=await f.issue(f.device,{scope:"profile-sign"});
 await f.ledger.observeAuthorization(profile,{...f.options,scope:"profile-sign"});
 await f.ledger.observeWithdrawal(await f.withdraw(2),f.options);
 assert.equal((await f.ledger.assertCurrent(profile,{...f.options,scope:"profile-sign"})).body.scope,"profile-sign");
 await assert.rejects(prepareDeviceVerifier(profile,{...f.options,scope:"profile-sign",verifierPeerId:f.replacement.peerId,ledger:f.ledger}),/scope mismatch/);
 await assert.rejects(openPersistentDeviceLedger({...f.config,verifierPeerId:f.replacement.peerId}),/missing/);
 f.advance(-1);await assert.rejects(f.ledger.assertCurrent(profile,{...f.options,scope:"profile-sign"}),/rollback/);
 f.advance(1);
 const k=JSON.stringify([f.root.peerId,f.verifier.peerId]);f.state.rows.set(k,{v:1,high:0,rows:[["bad"]]});
 await assert.rejects(f.open(false),/ledger row/);
 await assert.rejects(f.ledger.assertCurrent(profile,{...f.options,scope:"profile-sign"}),/ledger row/);
});
test("device withdrawal history is bounded and never silently evicted",async t=>{
 const f=await ledgerFixture(t);
 const first=await f.withdraw(2);await f.ledger.observeWithdrawal(first,f.options);
 for(let i=1;i<DEVICE_LEDGER_LIMITS.rows;i++){
  const id=encode64(crypto.getRandomValues(new Uint8Array(32)));
  await f.ledger.observeWithdrawal(await f.withdraw(1,{devicePeerId:id}),f.options);
 }
 const extra=await f.withdraw(1,{devicePeerId:f.replacement.peerId});
 await assert.rejects(f.ledger.observeWithdrawal(extra,f.options),/ledger full/);
 await f.ledger.observeWithdrawal(first,f.options);
 await assert.rejects(f.ledger.observeAuthorization(f.certificate,f.options),/Stale/);
});
test("configured device ledger cannot silently fall back to stateless verification",async t=>{
 const f=await ledgerFixture(t);
 for(const ledger of [null,{},false])await assert.rejects(prepareDeviceVerifier(f.certificate,{...f.options,ledger}),/Invalid device ledger/);
 await f.ledger.observeAuthorization(f.certificate,f.options);
 const v=await prepareDeviceVerifier(f.certificate,{...f.options,ledger:f.ledger});
 const proof=await proveDeviceAuthorization(f.device,f.certificate,v.challenge,f.options);
 f.ledger.close();await assert.rejects(v.verify(proof),/closed/);
 assert.equal((await verifyDeviceAuthorization(f.certificate,f.options)).body.device,f.device.peerId);
});

const nameNetwork=c.peerId, nameOpts={networkId:nameNetwork,allow:()=>true,clock:()=>now};
const named=(root,name,seq,opts={})=>issueNameRecord(root,{...nameOpts,name,seq,...opts});
const checkName=(w,root=a,opts={})=>verifyNameRecord(w,{...nameOpts,rootPeerId:root.peerId,...opts});
const observeName=(table,w,root=a)=>table.observe(w,{rootPeerId:root.peerId});
test("scoped name signature, canonical root and namespace",async()=>{
 const w=await named(a,"genesis",1),v=await checkName(w);
 assert.equal(v.body.name,"genesis");assert.equal(v.body.root,a.peerId);assert.equal(v.body.network,nameNetwork);
 await assert.rejects(checkName(w,b),/Unexpected name/);
 await assert.rejects(checkName(w,a,{networkId:b.peerId}),/Unexpected name/);
 const x=JSON.parse(w);x.rootSpki=b.spki;await assert.rejects(checkName(JSON.stringify(x)),/fingerprint/);
 x.rootSpki=a.spki;x.body.name="changed";await assert.rejects(checkName(JSON.stringify(x)),/signature/);
});
test("names reject invalid spelling, wire shape, bounds and consent",async()=>{
 for(const n of ["Abc","ab","éve"," eve","a--b","a-","a".repeat(25),"a_b"])await assert.rejects(named(a,n,1),/name/);
 const w=await named(a,"genesis",1),x=JSON.parse(w);x.body.extra=true;
 await assert.rejects(checkName(JSON.stringify(x)),/fields/);
 await assert.rejects(checkName("x".repeat(NAME_LIMITS.wire+1)),/wire/);
 await assert.rejects(named(a,"genesis",0),/sequence/);
 await assert.rejects(named(a,"genesis",1,{ttlMs:0}),/lifetime/);
 await assert.rejects(named(a,"genesis",1,{allow:()=>false}),/consent/);
 await assert.rejects(checkName(w,a,{allow:async()=>true}),/consent/);
});
test("name collisions return all sorted roots with no authoritative winner",async()=>{
 const t=new ScopedNameTable(nameOpts),wa=await named(a,"shared",1),wb=await named(b,"shared",1);
 await observeName(t,wa);assert.deepEqual(t.resolve("shared"),{status:"single-candidate",roots:[a.peerId]});
 await observeName(t,wb,b);assert.deepEqual(t.resolve("shared"),{status:"ambiguous",roots:[a.peerId,b.peerId].sort()});
 assert.deepEqual(t.resolve("missing"),{status:"not-found",roots:[]});
});
test("rename, withdrawal, stale conflict and explicit higher-sequence reclaim",async()=>{
 const t=new ScopedNameTable(nameOpts),first=await named(a,"genesis",1);
 await observeName(t,first);await observeName(t,first);
 await assert.rejects(observeName(t,await named(a,"other",1)),/Conflicting/);
 await observeName(t,await named(a,"second",2));assert.equal(t.resolve("genesis").status,"not-found");
 const withdrawn=await named(a,"",3);await observeName(t,withdrawn);await observeName(t,withdrawn);
 assert.equal(t.resolve("second").status,"not-found");await assert.rejects(observeName(t,first),/Stale/);
 await observeName(t,await named(a,"genesis",4));assert.equal(t.resolve("genesis").status,"single-candidate");
 await assert.rejects(observeName(t,withdrawn),/Stale/);
});
test("expiry, future skew, retained high-water and clock rollback",async()=>{
 let time=now;const t=new ScopedNameTable({...nameOpts,clock:()=>time});
 const short=await named(a,"genesis",5,{ttlMs:10});await observeName(t,short);
 time=now+10;assert.equal(t.resolve("genesis").status,"not-found");
 await assert.rejects(checkName(short,a,{clock:()=>time}),/lifetime/);
 await assert.rejects(observeName(t,await named(a,"genesis",4,{clock:()=>time})),/Stale/);
 await assert.rejects(checkName(await named(a,"genesis",6,{clock:()=>now+6000})),/issuance/);
 time=now;assert.throws(()=>t.resolve("genesis"),/regressing/);
});
test("bounded name history fails closed without eviction",async()=>{
 const t=new ScopedNameTable({...nameOpts,limit:1});
 await observeName(t,await named(a,"",1));
 await assert.rejects(observeName(t,await named(b,"other",1),b),/full/);
 await observeName(t,await named(a,"genesis",2));assert.equal(t.resolve("genesis").status,"single-candidate");
});
test("concurrent lower sequence cannot replace higher withdrawal",async()=>{
 const t=new ScopedNameTable(nameOpts),old=await named(a,"genesis",1),withdrawn=await named(a,"",2);
 await Promise.all([observeName(t,old).catch(e=>assert.match(e.message,/Stale/)),observeName(t,withdrawn)]);
 assert.equal(t.resolve("genesis").status,"not-found");
 await assert.rejects(observeName(t,old),/Stale/);
});
test("name table checks live consent and closure",async()=>{
 let allowed=true;const t=new ScopedNameTable({...nameOpts,allow:()=>allowed});
 const w=await named(a,"genesis",1);
 const pending=observeName(t,w);allowed=false;await assert.rejects(pending,/consent/);
 assert.throws(()=>t.resolve("genesis"),/consent/);allowed=true;
 assert.equal(t.resolve("genesis").status,"not-found");
 await observeName(t,w);t.close();assert.throws(()=>t.resolve("genesis"),/closed/);
 await assert.rejects(observeName(t,w),/closed/);
});

class DeviceTransportPC extends EventTarget{
 iceGatheringState="complete";connectionState="new";remoteCalls=0;createdChannels=0;
 createDataChannel(){this.createdChannels++;const channel=new EventTarget();channel.readyState="connecting";channel.close=()=>{channel.readyState="closed"};return channel}
 async createOffer(){return {type:"offer",sdp:"synthetic device offer"}}
 async createAnswer(){return {type:"answer",sdp:"synthetic device answer"}}
 async setLocalDescription(d){this.localDescription=d}
 async setRemoteDescription(d){this.remoteCalls++;this.remoteDescription=d}
 close(){this.connectionState="closed"}
}
function deviceTransportOptions(f,extra={}){return {rootPeerId:f.root.peerId,certificate:f.certificate,ledger:f.ledger,clock:f.options.clock,allow:()=>true,transport:{pcFactory:()=>new DeviceTransportPC()},...extra}}
async function deviceTransport(t,f,extra={}){const p=await createDeviceAuthorizedPeer(f.verifier,f.device.peerId,deviceTransportOptions(f,extra));t.after(()=>p.close());return p}
function legacyDevicePeer(t,f){const p=new PeerLab(f.device,f.verifier.peerId,{pcFactory:()=>new DeviceTransportPC()});t.after(()=>p.close());return p}
test("device transport denies absent observation before allocating peer connection",async t=>{
 const f=await ledgerFixture(t);let allocations=0;
 const cfg=deviceTransportOptions(f,{transport:{pcFactory:()=>{allocations++;return new DeviceTransportPC()}}});
 await assert.rejects(createDeviceAuthorizedPeer(f.verifier,f.device.peerId,cfg),/not current/);
 await assert.rejects(createDeviceAuthorizedPeer(f.verifier,f.device.peerId,{...cfg,ledger:null}),/ledger required/);
 assert.equal(allocations,0);
 await f.ledger.observeAuthorization(f.certificate,f.options);
 await assert.rejects(createDeviceAuthorizedPeer(f.verifier,f.replacement.peerId,cfg),/does not match/);
 await assert.rejects(createDeviceAuthorizedPeer(f.replacement,f.device.peerId,cfg),/scope mismatch/);
 await assert.rejects(createDeviceAuthorizedPeer(f.verifier,f.device.peerId,{...cfg,allow:()=>false}),/consent/);
 assert.equal(allocations,0);
});
test("device transport combines exact root authorization with signed pinned offer and answer",async t=>{
 const f=await ledgerFixture(t);await f.ledger.observeAuthorization(f.certificate,f.options);
 const p=await deviceTransport(t,f),other=legacyDevicePeer(t,f);
 const offer=await p.offer(),response=await other.answer(offer);await p.accept(response);
 assert.ok(p.verified&&other.verified);assert.equal(p.pc.remoteCalls,1);
 const evidence=await p.recheckDeviceAuthorization();assert.equal(evidence.root,f.root.peerId);assert.equal(evidence.peerId,f.device.peerId);assert.equal(evidence.local,f.verifier.peerId);
});
test("device transport responder denies withdrawal before remote SDP",async t=>{
 const f=await ledgerFixture(t);await f.ledger.observeAuthorization(f.certificate,f.options);
 const p=await deviceTransport(t,f),other=legacyDevicePeer(t,f),offer=await other.offer();
 await f.ledger.observeWithdrawal(await f.withdraw(2),f.options);
 await assert.rejects(p.answer(offer),/Stale/);assert.equal(p.pc.remoteCalls,0);assert.ok(p.closed);
});
test("device transport initiator denies withdrawal before accepting answer",async t=>{
 const f=await ledgerFixture(t);await f.ledger.observeAuthorization(f.certificate,f.options);
 const p=await deviceTransport(t,f),other=legacyDevicePeer(t,f),offer=await p.offer(),answer=await other.answer(offer);
 await f.ledger.observeWithdrawal(await f.withdraw(2),f.options);
 await assert.rejects(p.accept(answer),/Stale/);assert.equal(p.pc.remoteCalls,0);assert.ok(p.closed);
});
test("device transport denies expiration and consent loss before next operation",async t=>{
 const f=await ledgerFixture(t);await f.ledger.observeAuthorization(f.certificate,f.options);
 let allowed=true;const p=await deviceTransport(t,f,{allow:()=>allowed}),q=await deviceTransport(t,f);
 allowed=false;await assert.rejects(p.offer(),/consent/);assert.equal(p.pc.createdChannels,0);assert.ok(p.closed);
 f.advance(DEVICE_LIMITS.certificateMs);await assert.rejects(q.recheckDeviceAuthorization(),/lifetime/);assert.ok(q.closed);
});
test("device transport suppresses outgoing signal after consent changes during SDP generation",async t=>{
 const f=await ledgerFixture(t);await f.ledger.observeAuthorization(f.certificate,f.options);
 let allowed=true;const p=await deviceTransport(t,f,{allow:()=>allowed});
 const original=p.pc.createOffer.bind(p.pc);p.pc.createOffer=async()=>{allowed=false;return original()};
 await assert.rejects(p.offer(),/consent/);assert.ok(p.closed);
});
test("device transport rejects tampered signed signaling independently of current certificate",async t=>{
 const f=await ledgerFixture(t);await f.ledger.observeAuthorization(f.certificate,f.options);
 const p=await deviceTransport(t,f),other=legacyDevicePeer(t,f),raw=JSON.parse(await other.offer());
 raw.body.sdp+="tamper";await assert.rejects(p.answer(JSON.stringify(raw)),/signature/);
 assert.equal(p.pc.remoteCalls,0);assert.ok(p.closed);
});

const monitorWait=ms=>new Promise(r=>setTimeout(r,ms));
async function monitorUntil(fn){const end=performance.now()+3000;while(!fn()){if(performance.now()>=end)throw Error("Monitor test timeout");await monitorWait(10)}}
const fastMonitor={intervalMs:250,timeoutMs:1000};
test("live device monitor validates bounds before peer allocation and is opt-in",async t=>{
 const f=await ledgerFixture(t);await f.ledger.observeAuthorization(f.certificate,f.options);
 let allocated=0;
 for(const monitor of [true,[],{intervalMs:249},{intervalMs:5001},{timeoutMs:99},{timeoutMs:5001},{extra:true}]){
  await assert.rejects(createDeviceAuthorizedPeer(f.verifier,f.device.peerId,deviceTransportOptions(f,{monitor,transport:{pcFactory:()=>{allocated++;return new DeviceTransportPC()}}})),/Invalid live authorization/);
 }
 assert.equal(allocated,0);
 let allowed=true;const p=await deviceTransport(t,f,{allow:()=>allowed});allowed=false;
 await monitorWait(350);assert.equal(p.closed,false);await assert.rejects(p.recheckDeviceAuthorization(),/consent/);
});
test("live device monitor closes idle peer on observed withdrawal",async t=>{
 const f=await ledgerFixture(t);await f.ledger.observeAuthorization(f.certificate,f.options);
 const p=await deviceTransport(t,f,{monitor:fastMonitor});
 await f.ledger.observeWithdrawal(await f.withdraw(2),f.options);
 await monitorUntil(()=>p.closed);assert.equal(p.pc.connectionState,"closed");assert.match(p.closeReason,/authorization denied/);
});
test("live device monitor closes idle peer on consent loss, expiry or storage closure",async t=>{
 const f=await ledgerFixture(t);await f.ledger.observeAuthorization(f.certificate,f.options);
 let allowed=true;const p=await deviceTransport(t,f,{monitor:fastMonitor,allow:()=>allowed});
 allowed=false;await monitorUntil(()=>p.closed);
 const q=await deviceTransport(t,f,{monitor:fastMonitor});f.advance(DEVICE_LIMITS.certificateMs);
 await monitorUntil(()=>q.closed);
 f.advance(1);const fresh=await f.issue(f.device,{seq:2});await f.ledger.observeAuthorization(fresh,f.options);
 const z=await deviceTransport(t,f,{monitor:fastMonitor,certificate:fresh});f.ledger.close();
 await monitorUntil(()=>z.closed);
});
test("live device monitor never overlaps periodic checks and clears timers on close",async t=>{
 const f=await ledgerFixture(t);await f.ledger.observeAuthorization(f.certificate,f.options);
 const original=f.ledger.assertCurrent.bind(f.ledger);
 let calls=0,release;
 f.ledger.assertCurrent=(...args)=>{calls++;if(calls===1)return original(...args);return new Promise(r=>{release=()=>r(original(...args))})};
 const p=await deviceTransport(t,f,{monitor:fastMonitor});
 await monitorUntil(()=>calls===2);await monitorWait(300);assert.equal(calls,2);assert.equal(p.closed,false);
 p.close("manual monitor stop");release();await monitorWait(350);
 assert.equal(calls,2);assert.equal(p.closeReason,"manual monitor stop");
});
test("live device monitor times out stalled periodic check and ignores late success",async t=>{
 const f=await ledgerFixture(t);await f.ledger.observeAuthorization(f.certificate,f.options);
 const original=f.ledger.assertCurrent.bind(f.ledger);const valid=await original(f.certificate,f.options);
 let calls=0,release;
 f.ledger.assertCurrent=(...args)=>{calls++;return calls===1?original(...args):new Promise(r=>{release=r})};
 const p=await deviceTransport(t,f,{monitor:{intervalMs:250,timeoutMs:100}});
 await monitorUntil(()=>p.closed);assert.equal(calls,2);assert.equal(p.closeReason,"Device authorization monitor timeout");
 release(valid);await monitorWait(350);assert.equal(calls,2);assert.equal(p.closed,true);assert.equal(p.closeReason,"Device authorization monitor timeout");
});
test("live monitor initial deadline prevents allocation even after late success",async t=>{
 const f=await ledgerFixture(t);await f.ledger.observeAuthorization(f.certificate,f.options);
 const valid=await f.ledger.assertCurrent(f.certificate,f.options);let release,allocated=0;
 f.ledger.assertCurrent=()=>new Promise(r=>{release=r});
 await assert.rejects(createDeviceAuthorizedPeer(f.verifier,f.device.peerId,deviceTransportOptions(f,{monitor:{intervalMs:250,timeoutMs:100},transport:{pcFactory:()=>{allocated++;return new DeviceTransportPC()}}})),/authorization timeout/);
 release(valid);await monitorWait(20);assert.equal(allocated,0);
});
test("successful periodic checks continue until explicit close",async t=>{
 const f=await ledgerFixture(t);await f.ledger.observeAuthorization(f.certificate,f.options);
 const original=f.ledger.assertCurrent.bind(f.ledger);let calls=0;
 f.ledger.assertCurrent=(...args)=>{calls++;return original(...args)};
 const p=await deviceTransport(t,f,{monitor:fastMonitor});
 await monitorUntil(()=>calls>=3);assert.equal(p.closed,false);
 p.close();const count=calls;await monitorWait(350);assert.equal(calls,count);
});

async function durableNameFixture(t){
 const {factory,state}=deviceLedgerStorage();let time=now,allowed=true;
 const config={...nameOpts,verifierPeerId:c.peerId,factory,clock:()=>time,allow:()=>allowed};
 const open=async(provision,extra={})=>{const table=await openPersistentNameTable({...config,provision,...extra});t.after(()=>table.close());return table};
 const table=await open(true);return {factory,state,config,open,table,advance:ms=>{time+=ms},consent:v=>{allowed=v}};
}
test("persistent names require explicit scope provisioning",async t=>{
 const f=await durableNameFixture(t);
 await assert.rejects(f.open(true),/already provisioned/);
 await assert.rejects(f.open(false,{verifierPeerId:b.peerId}),/missing name history/);
 await assert.rejects(f.open(false,{networkId:b.peerId}),/missing name history/);
 await assert.rejects(openPersistentNameTable({...f.config,factory:deviceLedgerStorage().factory}),/not provisioned/);
 assert.deepEqual(await f.table.resolve("missing"),{status:"not-found",roots:[]});
});
test("persistent names retain collision and rename across reopen",async t=>{
 const f=await durableNameFixture(t);
 await observeName(f.table,await named(a,"shared",1));await observeName(f.table,await named(b,"shared",1),b);
 f.table.close();const table=await f.open(false);
 assert.deepEqual(await table.resolve("shared"),{status:"ambiguous",roots:[a.peerId,b.peerId].sort()});
 await observeName(table,await named(a,"genesis",2));
 assert.deepEqual(await table.resolve("shared"),{status:"single-candidate",roots:[b.peerId]});
 assert.deepEqual(await table.resolve("genesis"),{status:"single-candidate",roots:[a.peerId]});
});
test("persistent withdrawal survives expiry and rejects stale or conflicting record",async t=>{
 const f=await durableNameFixture(t),first=await named(a,"genesis",1);
 await observeName(f.table,first);await observeName(f.table,await named(a,"",2));f.table.close();
 f.advance(NAME_LIMITS.ttlMs+1);const table=await f.open(false);
 assert.equal((await table.resolve("genesis")).status,"not-found");
 const fresh=(seq)=>named(a,"genesis",seq,{clock:f.config.clock});
 await assert.rejects(observeName(table,await fresh(1)),/Stale/);
 await assert.rejects(observeName(table,await fresh(2)),/Conflicting/);
 await observeName(table,await fresh(3));assert.equal((await table.resolve("genesis")).status,"single-candidate");
});
test("persistent expiry retains sequence and rejects clock rollback after reopen",async t=>{
 const f=await durableNameFixture(t);
 await observeName(f.table,await named(a,"genesis",5,{ttlMs:10}));
 f.advance(10);assert.equal((await f.table.resolve("genesis")).status,"not-found");f.table.close();
 f.advance(-1);await assert.rejects(f.open(false),/clock rollback/);f.advance(1);
 const table=await f.open(false);await assert.rejects(observeName(table,await named(a,"genesis",4,{clock:f.config.clock})),/Stale/);
});
test("persistent names serialize concurrent handles without losing withdrawal or distinct roots",async t=>{
 const f=await durableNameFixture(t),other=await f.open(false);
 const wa=await named(a,"shared",1),wb=await named(b,"shared",1),wd=await named(a,"",2);
 await Promise.all([observeName(f.table,wa),observeName(other,wb,b)]);
 await Promise.all([observeName(f.table,wd),observeName(other,wa).catch(e=>assert.match(e.message,/Stale/))]);
 assert.deepEqual(await other.resolve("shared"),{status:"single-candidate",roots:[b.peerId]});
 await assert.rejects(observeName(other,wa),/Stale/);
});
test("persistent names reverify stored signatures and reject corrupt state",async t=>{
 const f=await durableNameFixture(t);await observeName(f.table,await named(a,"genesis",1));
 const k=JSON.stringify([nameNetwork,c.peerId]),saved=structuredClone(f.state.rows.get(k));
 const bad=structuredClone(saved),wire=JSON.parse(bad.rows[0][1]);wire.body.name="changed";bad.rows[0][1]=JSON.stringify(wire);f.state.rows.set(k,bad);
 await assert.rejects(f.table.resolve("changed"),/signature/);
 await assert.rejects(observeName(f.table,await named(a,"genesis",2)),/signature/);
 f.state.rows.set(k,{...saved,rows:[["bad"]]});await assert.rejects(f.table.resolve("genesis"),/Invalid name history row/);
});
test("persistent names enforce live consent, root pin, and closed handle",async t=>{
 const f=await durableNameFixture(t),w=await named(a,"genesis",1);
 await assert.rejects(observeName(f.table,w,b),/Unexpected name/);
 f.consent(false);await assert.rejects(observeName(f.table,w),/consent/);await assert.rejects(f.table.resolve("genesis"),/consent/);
 f.consent(true);await observeName(f.table,w);f.table.close();await assert.rejects(f.table.resolve("genesis"),/closed/);
});
test("persistent names bound retained roots without eviction",async t=>{
 const f=await durableNameFixture(t);await observeName(f.table,await named(a,"",1));
 for(let i=1;i<NAME_LIMITS.roots;i++){const root=await createIdentity();await observeName(f.table,await named(root,"",1),root)}
 await assert.rejects(observeName(f.table,await named(b,"other",1),b),/full/);
 await observeName(f.table,await named(a,"genesis",2));assert.equal((await f.table.resolve("genesis")).status,"single-candidate");
});

test("persistent name operation consent is checked before commit",async t=>{
 const f=await durableNameFixture(t),w=await named(a,"genesis",1);
 let count=0;
 await assert.rejects(f.table.observe(w,{rootPeerId:a.peerId,allow:()=>++count<4}),/consent/);
 assert.equal((await f.table.resolve("genesis")).status,"not-found");
 f.table.assertScope(nameNetwork,c.peerId);assert.throws(()=>f.table.assertScope(nameNetwork,b.peerId),/scope mismatch/);
});

async function replacementFixture(t){
 const f=await ledgerFixture(t),withdrawal=await f.withdraw(2),replacementCert=await f.issue(f.replacement);
 const config={...f.options,oldDevicePeerId:f.device.peerId,replacementPeerId:f.replacement.peerId};
 const replace=(w=withdrawal,c=replacementCert,opts=config,ledger=f.ledger)=>ledger.observeReplacement(w,c,opts);
 return {...f,withdrawal,replacementCert,replace,replaceOptions:config};
}
test("atomic replacement records withdrawal and new authorization together, then proves new device",async t=>{
 const f=await replacementFixture(t);await f.ledger.observeAuthorization(f.certificate,f.options);
 const pending=await prepareDeviceVerifier(f.certificate,{...f.options,ledger:f.ledger});
 const proof=await proveDeviceAuthorization(f.device,f.certificate,pending.challenge,f.options);
 const before=f.state.writes,result=await f.replace();
 assert.equal(f.state.writes,before+1);assert.equal(result.root,f.root.peerId);assert.equal(result.replacementDevice,f.replacement.peerId);
 await assert.rejects(pending.verify(proof),/Stale/);
 await assert.rejects(f.ledger.assertCurrent(f.certificate,f.options),/Stale/);
 const v=await prepareDeviceVerifier(f.replacementCert,{...f.options,ledger:f.ledger});
 await assert.rejects(proveDeviceAuthorization(f.device,f.replacementCert,v.challenge,f.options),/Wrong device/);
 assert.equal((await v.verify(await proveDeviceAuthorization(f.replacement,f.replacementCert,v.challenge,f.options))).device,f.replacement.peerId);
 assert.deepEqual(await f.replace(),result);
 f.ledger.close();const reopened=await f.open(false);t.after(()=>reopened.close());
 await assert.rejects(reopened.observeAuthorization(f.certificate,f.options),/Stale/);
 assert.equal((await reopened.assertCurrent(f.replacementCert,f.options)).body.device,f.replacement.peerId);
});
test("atomic replacement rejects missing old state and independently pinned scope/device mismatches",async t=>{
 const f=await replacementFixture(t);
 await assert.rejects(f.replace(),/Old device not observed/);await f.ledger.observeAuthorization(f.certificate,f.options);
 const before=f.state.writes;
 for(const opts of [{...f.replaceOptions,rootPeerId:f.replacement.peerId},{...f.replaceOptions,verifierPeerId:f.device.peerId},{...f.replaceOptions,replacementPeerId:f.device.peerId},{...f.replaceOptions,oldDevicePeerId:f.verifier.peerId},{...f.replaceOptions,scope:"profile-sign"}])
  await assert.rejects(f.replace(f.withdrawal,f.replacementCert,opts));
 assert.equal(f.state.writes,before);await f.ledger.assertCurrent(f.certificate,f.options);
});
test("atomic replacement rejects tampered or expired certificate without withdrawing old device",async t=>{
 const f=await replacementFixture(t);await f.ledger.observeAuthorization(f.certificate,f.options);
 const bad=JSON.parse(f.replacementCert);bad.body.seq=9;
 const short=await f.issue(f.replacement,{ttlMs:1});
 f.advance(1);const before=f.state.writes;
 await assert.rejects(f.replace(f.withdrawal,JSON.stringify(bad)),/signature/);
 await assert.rejects(f.replace(f.withdrawal,short),/lifetime/);
 assert.equal(f.state.writes,before);await f.ledger.assertCurrent(f.certificate,f.options);
 await assert.rejects(f.ledger.assertCurrent(f.replacementCert,f.options),/not current/);
});
test("atomic replacement rejects nonadvancing withdrawal and prior replacement history",async t=>{
 const f=await replacementFixture(t);await f.ledger.observeAuthorization(f.certificate,f.options);
 const stale=await f.withdraw(1);let before=f.state.writes;
 await assert.rejects(f.replace(stale),/must advance/);assert.equal(f.state.writes,before);
 await f.ledger.observeAuthorization(f.replacementCert,f.options);before=f.state.writes;
 await assert.rejects(f.replace(),/already observed/);assert.equal(f.state.writes,before);
 await f.ledger.assertCurrent(f.certificate,f.options);
});
test("atomic replacement preserves newer withdrawal and refuses partial replay",async t=>{
 const f=await replacementFixture(t);await f.ledger.observeAuthorization(f.certificate,f.options);await f.replace();
 const later=await f.withdraw(2,{devicePeerId:f.replacement.peerId});
 await f.ledger.observeWithdrawal(later,f.options);const before=f.state.writes;
 await assert.rejects(f.replace(),/conflicts/);assert.equal(f.state.writes,before);
 await assert.rejects(f.ledger.assertCurrent(f.replacementCert,f.options),/Stale/);
});
test("atomic replacement concurrent stale update cannot resurrect old device",async t=>{
 const f=await replacementFixture(t);await f.ledger.observeAuthorization(f.certificate,f.options);
 const other=await f.open(false);t.after(()=>other.close());
 await Promise.all([f.replace(),other.observeAuthorization(f.certificate,f.options).catch(e=>assert.match(e.message,/Stale/))]);
 await assert.rejects(other.assertCurrent(f.certificate,f.options),/Stale/);
 assert.equal((await other.assertCurrent(f.replacementCert,f.options)).body.device,f.replacement.peerId);
});
test("atomic replacement fails closed on consent loss before transaction",async t=>{
 const f=await replacementFixture(t);await f.ledger.observeAuthorization(f.certificate,f.options);
 let calls=0;const before=f.state.writes;
 await assert.rejects(f.replace(f.withdrawal,f.replacementCert,{...f.replaceOptions,allow:()=>++calls<4}),/consent/);
 assert.equal(f.state.writes,before);await f.ledger.assertCurrent(f.certificate,f.options);
});
test("atomic replacement at ledger capacity does not partially withdraw old device",async t=>{
 const f=await replacementFixture(t);await f.ledger.observeAuthorization(f.certificate,f.options);
 for(let i=1;i<DEVICE_LEDGER_LIMITS.rows;i++){
  const extra=await createIdentity();await f.ledger.observeAuthorization(await f.issue(extra),f.options);
 }
 const before=f.state.writes;await assert.rejects(f.replace(),/full/);assert.equal(f.state.writes,before);
 await f.ledger.assertCurrent(f.certificate,f.options);
 await assert.rejects(f.ledger.assertCurrent(f.replacementCert,f.options),/not current/);
});
