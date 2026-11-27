import test from "node:test";
import assert from "node:assert/strict";
import {createIdentity,digest,encode64} from "../src/identity/identity.mjs";
import {signRoute} from "../src/discovery/routes.mjs";
import {issueCapability,capabilityReplay} from "../src/discovery/capabilities.mjs";
import {resolveApprovedProvider,acquireFromApprovedRoute} from "../src/discovery/provider-trust.mjs";

const [a,b,p,q]=await Promise.all(Array.from({length:4},()=>createIdentity()));
const networkId=await digest(new TextEncoder().encode("SR-03 synthetic network"));
const otherNetwork=await digest(new TextEncoder().encode("other network"));
const unknown="https://unknown.example/mailbox",known="https://approved.example/mailbox";
const opts={networkId,requester:a.peerId,target:b.peerId};
const policy=x=>x.networkId===networkId&&x.requester===a.peerId&&x.target===b.peerId&&x.owner===b.peerId&&x.role==="offer"&&x.endpoint===known?p.peerId:null;
const route=()=>signRoute(b,{networkId,seq:1,endpoints:[unknown,known]});

test("selects only independently approved signed endpoint without probing",async()=>{
 const selected=await resolveApprovedProvider(await route(),{...opts,approve:policy});
 assert.equal(selected.endpoint,known);assert.equal(selected.issuer,p.peerId);
 assert.equal(selected.providerURL,"https://approved.example/capability");
 assert.ok(Object.isFrozen(selected));
});
test("unknown provider, withdrawal, non-HTTPS, wrong owner or network denied",async()=>{
 const wire=await route();
 await assert.rejects(resolveApprovedProvider(wire,opts),/No independently approved/);
 await assert.rejects(resolveApprovedProvider(wire,{...opts,networkId:otherNetwork,approve:policy}),/network/);
 await assert.rejects(resolveApprovedProvider(wire,{...opts,target:q.peerId,approve:policy}),/owner/);
 for(const endpoints of [[],[unknown],["http://127.0.0.1:1234/mailbox"]]){
  const w=await signRoute(b,{networkId,seq:2,endpoints});
  await assert.rejects(resolveApprovedProvider(w,{...opts,approve:policy}),/No independently approved/);
 }
 const http=await signRoute(b,{networkId,seq:3,endpoints:["http://127.0.0.1:1234/mailbox"]});
 await assert.rejects(resolveApprovedProvider(http,{...opts,approve:()=>p.peerId}),/No independently approved/);
});
test("rejects tampered or stale route before approval",async()=>{
 const wire=await route(),x=JSON.parse(wire);
 x.body.endpoints=[known];let calls=0;
 const approve=()=>{calls++;return p.peerId};
 await assert.rejects(resolveApprovedProvider(JSON.stringify(x),{...opts,approve}),/signature/);
 const now=Date.now(),stale=await signRoute(b,{networkId,seq:1,endpoints:[known],now:now-60000});
 await assert.rejects(resolveApprovedProvider(stale,{...opts,approve,clock:()=>now}),/Expired/);
 assert.equal(calls,0);
});
test("answer role requires route owner and separately approved opposite peer",async()=>{
 const wire=await route();
 const answer={networkId,requester:b.peerId,target:a.peerId,role:"answer"};
 await assert.rejects(resolveApprovedProvider(wire,{...answer,approve:policy}),/No independently approved/);
 const x=await resolveApprovedProvider(wire,{...answer,approve:c=>c.role==="answer"&&c.owner===b.peerId&&c.target===a.peerId&&c.endpoint===known?p.peerId:null});
 assert.equal(x.issuer,p.peerId);
});
test("unapproved origins and revoked selection produce no HTTP request",async t=>{
 const fetch=t.mock.method(globalThis,"fetch",()=>{throw Error("unexpected request")});
 const wire=await route();
 await assert.rejects(acquireFromApprovedRoute(a,wire,{networkId,target:b.peerId,replay:capabilityReplay()}),/No independently approved/);
 let calls=0;
 await assert.rejects(acquireFromApprovedRoute(a,wire,{networkId,target:b.peerId,approve:x=>policy(x)&&++calls===1?p.peerId:null,replay:capabilityReplay()}),/denied/);
 assert.equal(fetch.mock.callCount(),0);
});
test("acquires from approved origin and rejects issuer substitution or approval loss",async t=>{
 let revoked=false,wrongIssuer=false,withdrawDuringFetch=false;
 const token=encode64(crypto.getRandomValues(new Uint8Array(32)));
 const fetch=t.mock.method(globalThis,"fetch",async(url,init)=>{
  assert.equal(url,"https://approved.example/capability");
  assert.equal(init.redirect,"error");assert.equal(init.credentials,"omit");
  const {request,route}=JSON.parse(init.body);
  const grant=await issueCapability(wrongIssuer?q:p,request,route,{allow:x=>x.endpoint===known&&x.requester===a.peerId&&x.target===b.peerId,mint:()=>token,replay:capabilityReplay()});
  if(withdrawDuringFetch)revoked=true;
  return new Response(grant,{status:200});
 });
 const wire=await route(),acquire=()=>acquireFromApprovedRoute(a,wire,{networkId,target:b.peerId,approve:x=>revoked?null:policy(x),replay:capabilityReplay()});
 assert.deepEqual(await acquire(),{url:known,token});
 wrongIssuer=true;await assert.rejects(acquire(),/binding/);
 wrongIssuer=false;withdrawDuringFetch=true;await assert.rejects(acquire(),/denied/);
 assert.equal(fetch.mock.callCount(),3);
});
