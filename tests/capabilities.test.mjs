import test from "node:test";
import assert from "node:assert/strict";
import {createIdentity,digest,encode64,ReplayGuard,openPersistentReplay,PersistentReplayGuard} from "../src/identity/identity.mjs";
import {signRoute} from "../src/discovery/routes.mjs";
import {createCapabilityRequest,issueCapability,redeemCapability,capabilityReplay} from "../src/discovery/capabilities.mjs";
const [a,b,provider,other]=await Promise.all(Array.from({length:4},()=>createIdentity()));
const networkId=await digest(new TextEncoder().encode("synthetic R9"));
const endpoint="https://provider.example/mailbox",now=Date.now();
const route=await signRoute(b,{networkId,seq:1,endpoints:[endpoint],now});
const token=encode64(crypto.getRandomValues(new Uint8Array(32)));
const allow=x=>x.networkId===networkId&&x.requester===a.peerId&&x.target===b.peerId&&x.endpoint===endpoint;
const request=()=>createCapabilityRequest(a,route,{networkId,target:b.peerId,endpoint,allow,now});
const issue=(w,options={})=>issueCapability(provider,w,route,{allow,mint:()=>token,replay:capabilityReplay(),clock:()=>now,...options});
const redeem=(g,w,options={})=>redeemCapability(g,w,route,{issuer:provider.peerId,requester:a.peerId,allow,replay:capabilityReplay(),now,...options});
test("authorized grant binds discovered route, requester and issuer",async()=>{
 const w=await request(),g=await issue(w);assert.deepEqual(await redeem(g,w),{url:endpoint,token});
 assert.equal(JSON.stringify(JSON.parse(w).body).includes(token),false);
});
test("consent and independent policy default to deny",async()=>{
 await assert.rejects(createCapabilityRequest(a,route,{networkId,target:b.peerId,endpoint,now}),/denied/);
 const w=await request();let minted=0;
 await assert.rejects(issue(w,{allow:()=>false,mint:()=>{minted++;return token}}),/denied/);
 assert.equal(minted,0);
 await assert.rejects(redeem(await issue(w),w,{allow:()=>false}),/denied/);
 await assert.rejects(createCapabilityRequest(a,route,{networkId,target:b.peerId,endpoint:"https://wrong.example/mailbox",allow:()=>true,now}),/mismatch/);
});
test("request and grant replay fail closed",async()=>{
 const w=await request(),server=capabilityReplay(),client=capabilityReplay();
 const g=await issue(w,{replay:server});await assert.rejects(issue(w,{replay:server}),/replay/i);
 await redeem(g,w,{replay:client});await assert.rejects(redeem(g,w,{replay:client}),/replay/i);
});
test("tampered request, wrong issuer, recipient, role and grant signature rejected",async()=>{
 const w=await request(),g=await issue(w),bad=JSON.parse(w);bad.body.nonce=encode64(crypto.getRandomValues(new Uint8Array(16)));
 await assert.rejects(issue(JSON.stringify(bad)),/signature/);
 await assert.rejects(redeem(g,w,{issuer:other.peerId}),/binding/);
 await assert.rejects(redeem(g,w,{requester:other.peerId}),/recipient/);
 const x=JSON.parse(g);x.body.role="answer";await assert.rejects(redeem(JSON.stringify(x),w),/binding/);
 x.body.role="offer";x.body.token=encode64(crypto.getRandomValues(new Uint8Array(32)));await assert.rejects(redeem(JSON.stringify(x),w),/signature/);
 await assert.rejects(redeem(g,await request()),/binding/);
});
test("expired and withdrawn routes or consent revoked during issuance cannot authorize",async()=>{
 const w=await request(),g=await issue(w);
 await assert.rejects(redeem(g,w,{now:now+15000}),/Expired/);
 await assert.rejects(issue(w,{clock:()=>now+15000}),/Expired/);
 const withdrawal=await signRoute(b,{networkId,seq:2,endpoints:[],now});
 await assert.rejects(redeemCapability(g,w,withdrawal,{issuer:provider.peerId,requester:a.peerId,allow,replay:capabilityReplay(),now}),/mismatch/);
 let consent=true;await assert.rejects(issue(w,{allow:()=>consent,mint:()=>{consent=false;return token}}),/denied/);
});

test("answer role is independently signed by route owner and bound to the opposite peer",async()=>{
 const answerToken=encode64(crypto.getRandomValues(new Uint8Array(32)));
 const policy=x=>x.networkId===networkId&&x.requester===b.peerId&&x.target===a.peerId&&x.endpoint===endpoint&&x.role==="answer";
 const w=await createCapabilityRequest(b,route,{networkId,target:a.peerId,endpoint,role:"answer",allow:policy,now});
 const g=await issue(w,{allow:policy,mint:()=>answerToken});
 assert.equal(JSON.parse(g).body.role,"answer");
 assert.deepEqual(await redeem(g,w,{requester:b.peerId,allow:policy}),{url:endpoint,token:answerToken});
 await assert.rejects(redeem(g,w,{requester:a.peerId,allow:()=>true}),/recipient/);
 await assert.rejects(createCapabilityRequest(a,route,{networkId,target:b.peerId,endpoint,role:"answer",allow:()=>true,now}),/mismatch/);
 const x=JSON.parse(w);x.body.role="offer";
 await assert.rejects(issue(JSON.stringify(x),{allow:()=>true}),/mismatch|signature/);
});
test("offer and answer grants cannot be exchanged between distinct signed requests",async()=>{
 const w=await request(),g=await issue(w);
 const aw=await createCapabilityRequest(b,route,{networkId,target:a.peerId,endpoint,role:"answer",allow:()=>true,now});
 await assert.rejects(redeem(g,aw,{requester:b.peerId,allow:()=>true}),/binding/);
 await assert.rejects(createCapabilityRequest(a,route,{networkId,target:b.peerId,endpoint,role:"relay",allow:()=>true,now}),/role/);
});

test("capability expiration during asynchronous signing or verification is rejected",async()=>{
 const advancing=()=>{let calls=0;return ()=>calls++===0?now:now+15000};
 await assert.rejects(createCapabilityRequest(a,route,{networkId,target:b.peerId,endpoint,allow,clock:advancing()}),/Expired/);
 const w=await request(),g=await issue(w);
 let minted=0;
 await assert.rejects(issue(w,{clock:advancing(),mint:()=>{minted++;return token}}),/Expired/);
 assert.equal(minted,0);
 await assert.rejects(redeem(g,w,{now:undefined,clock:advancing()}),/Expired/);
 let checks=0;await assert.rejects(createCapabilityRequest(a,route,{networkId,target:b.peerId,endpoint,now,allow:()=>++checks===1}),/denied/);
});

test("live default clock works without deterministic timestamp overrides",async()=>{
 const liveRoute=await signRoute(b,{networkId,seq:1,endpoints:[endpoint]});
 const w=await createCapabilityRequest(a,liveRoute,{networkId,target:b.peerId,endpoint,allow});
 const g=await issueCapability(provider,w,liveRoute,{allow,mint:()=>token,replay:capabilityReplay()});
 assert.deepEqual(await redeemCapability(g,w,liveRoute,{issuer:provider.peerId,requester:a.peerId,allow,replay:capabilityReplay()}),{url:endpoint,token});
});

test("persistent replay requires explicit storage and controlled construction",async()=>{
 await assert.rejects(openPersistentReplay({networkId,principal:a.peerId,purpose:"redeemer",factory:null}),/unavailable/);
 await assert.rejects(openPersistentReplay({networkId,principal:a.peerId,purpose:"invalid",factory:null}),/purpose/);
 assert.throws(()=>new PersistentReplayGuard(null,"scope"),/openPersistentReplay/);
});
test("capability expiry or consent loss while awaiting replay reservation fails closed",async()=>{
 const w=await request(),g=await issue(w);
 let time=now,minted=0;
 class SlowGuard extends ReplayGuard{async consume(...args){super.consume(...args);time=now+15000}}
 await assert.rejects(issue(w,{replay:new SlowGuard(),clock:()=>time,mint:()=>{minted++;return token}}),/Expired/);
 assert.equal(minted,0);time=now;
 await assert.rejects(redeem(g,w,{now:undefined,clock:()=>time,replay:new SlowGuard()}),/Expired/);
 let consent=true;
 class RevokingGuard extends ReplayGuard{async consume(...args){super.consume(...args);consent=false}}
 await assert.rejects(redeem(g,w,{replay:new RevokingGuard(),allow:()=>consent}),/denied/);
});
