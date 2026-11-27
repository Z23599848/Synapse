// SR-04a: real IndexedDB transactions, same-origin fresh tabs, synthetic signed capability replay.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtemp,readFile,rm,access} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {createServer} from "node:http";
import {once} from "node:events";
import {performance} from "node:perf_hooks";
import {createIdentity,digest,encode64} from "../../src/identity/identity.mjs";
import {signRoute} from "../../src/discovery/routes.mjs";
import {createCapabilityRequest,issueCapability,capabilityReplay} from "../../src/discovery/capabilities.mjs";

const root=resolve(import.meta.dirname,"../..");
const routes=new Set(["/lab/webrtc/index.html","/lab/webrtc/style.css","/lab/webrtc/app.mjs","/src/identity/identity.mjs","/src/transport/session.mjs","/src/transport/benchmark.mjs","/src/discovery/contacts.mjs","/src/discovery/node.mjs","/src/discovery/introductions.mjs","/src/dna/manifest.mjs","/src/dna/replica.mjs","/src/dna/storage.mjs","/src/discovery/routes.mjs","/src/discovery/capabilities.mjs"]);
const mime={html:"text/html; charset=utf-8",css:"text/css; charset=utf-8",mjs:"text/javascript; charset=utf-8"};
const server=createServer(async(req,res)=>{
  const p=req.url==="/lab/webrtc/"?"/lab/webrtc/index.html":req.url;
  if(!routes.has(p)){res.writeHead(404);res.end();return}
  try{const data=await readFile(join(root,p));res.writeHead(200,{"Content-Type":mime[p.split(".").pop()],"Cache-Control":"no-store"});res.end(data)}
  catch{res.writeHead(500);res.end()}
});
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,label,ms=30000){
  const end=performance.now()+ms;let last;
  while(performance.now()<end){try{last=await fn();if(last)return last}catch(e){last=e.message}await pause(100)}
  throw Error("Timeout: "+label+" ("+String(last)+")");
}
const candidates=[process.env.CHROME_BIN,"/usr/bin/google-chrome","/usr/bin/google-chrome-stable","/usr/bin/chromium","/usr/bin/chromium-browser"].filter(Boolean);
let exe;
for(const p of candidates){try{await access(p);exe=p;break}catch{}}
assert.ok(exe,"Chromium/Chrome executable required; set CHROME_BIN");
const profile=await mkdtemp(join(tmpdir(),"synapse-chrome-"));
let chrome,ws;
const pending=new Map();let serial=0;
function cmd(method,params={},sessionId){
  return new Promise((resolve,reject)=>{
    const id=++serial;const timer=setTimeout(()=>{pending.delete(id);reject(Error("CDP timeout: "+method))},15000);
    pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}));
  })
}
async function evaluate(s,expression){
  const r=await cmd("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true},s);
  if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);
  return r.result.value;
}
const q=(id)=>"document.getElementById("+JSON.stringify(id)+")";
const read=(s,id,prop="textContent")=>evaluate(s,q(id)+"."+prop);
const click=(s,id)=>evaluate(s,"(()=>{const e="+q(id)+";if(e.disabled)throw Error('Disabled control');e.click();return true})()");
const set=(s,id,value)=>evaluate(s,q(id)+".value="+JSON.stringify(value));
async function tab(url){
  const {targetId}=await cmd("Target.createTarget",{url:"about:blank"});
  const {sessionId}=await cmd("Target.attachToTarget",{targetId,flatten:true});
  await cmd("Page.enable",{},sessionId);await cmd("Runtime.enable",{},sessionId);
  await cmd("Page.navigate",{url},sessionId);
  await until(()=>evaluate(sessionId,"document.readyState==='complete' && !!document.getElementById('identity') && !document.getElementById('identity').disabled"),"UI load");
  return {targetId,sessionId};
}
async function setupPair(a,b){
  for(const s of [a,b])await click(s,"identity");
  const pa=await until(async()=>{const v=await read(a,"local");return /^[A-Za-z0-9_-]{43}$/.test(v)?v:false},"A fingerprint");
  const pb=await until(async()=>{const v=await read(b,"local");return /^[A-Za-z0-9_-]{43}$/.test(v)?v:false},"B fingerprint");
  assert.notEqual(pa,pb);await set(a,"peer",pb);await set(b,"peer",pa);
  await click(a,"offer");
  return until(()=>read(a,"outgoing","value"),"signed offer",40000);
}
try{
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const url="http://127.0.0.1:"+server.address().port+"/lab/webrtc/";
  chrome=spawn(exe,["--headless=new","--no-sandbox","--disable-dev-shm-usage","--no-first-run","--no-default-browser-check","--disable-background-networking","--remote-debugging-port=0","--user-data-dir="+profile,"about:blank"],{stdio:"ignore"});
  chrome.on("error",()=>{});
  const port=await until(async()=>{const p=(await readFile(join(profile,"DevToolsActivePort"),"utf8")).split("\n")[0];return /^\d+$/.test(p)?p:false},"DevTools port");
  const info=await (await fetch("http://127.0.0.1:"+port+"/json/version")).json();
  ws=new WebSocket(info.webSocketDebuggerUrl);await once(ws,"open");
  ws.addEventListener("message",e=>{const m=JSON.parse(e.data);const p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)});
  const [a,b,p]=await Promise.all([createIdentity(),createIdentity(),createIdentity()]);
  const networkId=await digest(new TextEncoder().encode("SR-04a synthetic network"));
  const now=Date.now(),endpoint="https://provider.example/mailbox";
  const route=await signRoute(b,{networkId,seq:1,endpoints:[endpoint],now});
  const issuerReplay=capabilityReplay();
  const fixture=async()=>{
   const request=await createCapabilityRequest(a,route,{networkId,target:b.peerId,endpoint,now,allow:()=>true});
   const token=encode64(crypto.getRandomValues(new Uint8Array(32)));
   const grant=await issueCapability(p,request,route,{allow:()=>true,replay:issuerReplay,mint:()=>token,clock:()=>now});
   return {request,grant,token};
  };
  const [first,second,third]=await Promise.all([fixture(),fixture(),fixture()]);
  const scope={networkId,principal:a.peerId,purpose:"redeemer"};
  const cfg={scope,now,issuer:p.peerId,requester:a.peerId,route,first,second,third,endpoint};
  const setup=async session=>evaluate(session,`(async()=>{const i=await import('/src/identity/identity.mjs'),c=await import('/src/discovery/capabilities.mjs');const x=${JSON.stringify(cfg)};globalThis.sr={...x,...i,...c};sr.open=provision=>i.openPersistentReplay({...x.scope,provision});sr.redeem=(f,replay,options={})=>c.redeemCapability(f.grant,f.request,x.route,{issuer:x.issuer,requester:x.requester,allow:()=>true,now:x.now,replay,...options});sr.reject=async(fn,pattern)=>{try{await fn();return false}catch(e){return pattern.test(e.message)}};return true})()`);
  const A=await tab(url);await setup(A.sessionId);
  const initial=await evaluate(A.sessionId,`(async()=>{const s=sr;const missing=await s.reject(()=>s.open(false),/abort|open|missing/i);const guard=await s.open(true);const result=await s.redeem(s.first,guard);const duplicateProvision=await s.reject(()=>s.open(true),/already provisioned/);guard.close();return {missing,accepted:result.url===s.endpoint&&result.token===s.first.token,duplicateProvision}})()`);
  assert.deepEqual(initial,{missing:true,accepted:true,duplicateProvision:true});
  await cmd("Target.closeTarget",{targetId:A.targetId});
  const B=await tab(url),C=await tab(url);await setup(B.sessionId);await setup(C.sessionId);
  const reopened=await evaluate(B.sessionId,`(async()=>{const s=sr;s.guard=await s.open(false);return s.reject(()=>s.redeem(s.first,s.guard),/Replay/)})()`);
  assert.equal(reopened,true);
  await evaluate(C.sessionId,"sr.open(false).then(x=>{sr.guard=x;return true})");
  const race=await Promise.all([B,C].map(t=>evaluate(t.sessionId,`(async()=>{try{await sr.redeem(sr.second,sr.guard);return "accepted"}catch(e){if(/Replay/.test(e.message))return "replay";throw e}})()`)));
  assert.deepEqual(race.sort(),["accepted","replay"]);
  const checks=await evaluate(B.sessionId,`(async()=>{const s=sr;const wrong=await s.openPersistentReplay({...s.scope,purpose:"issuer",provision:true});const wrongScope=await s.reject(()=>s.redeem(s.third,wrong),/scope mismatch/);const nonce=s.randomNonce();await wrong.consume(s.issuer,nonce,s.now+1000,s.now+1);const rollback=await s.reject(()=>wrong.consume(s.issuer,s.randomNonce(),s.now+1000,s.now),/clock rollback/);wrong.close();const fresh=await s.openPersistentReplay({...s.scope,principal:s.issuer,purpose:"issuer",provision:true});for(let k=0;k<64;k++)await fresh.consume(s.requester,s.randomNonce(),s.now+1000,s.now);const capacity=await s.reject(()=>fresh.consume(s.requester,s.randomNonce(),s.now+1000,s.now),/full/);await fresh.consume(s.requester,s.randomNonce(),s.now+2000,s.now+1000);fresh.close();let calls=0;const revoked=await s.reject(()=>s.redeem(s.third,s.guard,{allow:()=>++calls<3}),/denied/);const burned=await s.reject(()=>s.redeem(s.third,s.guard),/Replay/);return {wrongScope,rollback,capacity,pruned:true,revoked,burned}})()`);
  assert.deepEqual(checks,{wrongScope:true,rollback:true,capacity:true,pruned:true,revoked:true,burned:true});
  const issuerChecks=await evaluate(B.sessionId,`(async()=>{const s=sr,provider=await s.createIdentity(),scope={networkId:s.scope.networkId,principal:provider.peerId,purpose:"issuer"};const missingScope=await s.reject(()=>s.openPersistentReplay(scope),/Invalid or missing/);let guard=await s.openPersistentReplay({...scope,provision:true}),minted=0;const issue=()=>s.issueCapability(provider,s.first.request,s.route,{allow:()=>true,replay:guard,clock:()=>s.now,mint:()=>{minted++;return s.first.token}});await issue();guard.close();guard=await s.openPersistentReplay(scope);const issuerReopen=await s.reject(issue,/Replay/);guard.close();return {missingScope,issuerReopen,minted}})()`);
  assert.deepEqual(issuerChecks,{missingScope:true,issuerReopen:true,minted:1});
  for(const t of [B,C])await evaluate(t.sessionId,"sr.guard.close()");
  const corrupt=await evaluate(B.sessionId,`(async()=>{const s=sr;await new Promise((resolve,reject)=>{const req=indexedDB.open("synapse-lab-capability-replay-v1",1);req.onerror=()=>reject(req.error);req.onsuccess=()=>{const db=req.result,tx=db.transaction("scopes","readwrite");tx.objectStore("scopes").put({v:1,high:"invalid",entries:[]},JSON.stringify([s.scope.networkId,s.scope.principal,s.scope.purpose]));tx.oncomplete=()=>{db.close();resolve()};tx.onabort=()=>{db.close();reject(tx.error)}}});return s.reject(()=>s.open(false),/Invalid or missing/)})()`);
  assert.equal(corrupt,true);
  console.log(JSON.stringify({case:"SR04a-persistent-replay",browser:info.Browser,physicalHosts:1,originalTabClosed:true,sameOrigin:true,actualSignedGrant:true,concurrentHandles:true,exactlyOneConcurrentAcceptance:true,corruptStateRejected:corrupt,...initial,reopened,...checks,...issuerChecks,deviceReboot:false,crossOrigin:false}));

}catch(e){console.error(e.message);process.exitCode=1}
finally{
 ws?.close();for(const p of pending.values())clearTimeout(p.timer);
 chrome?.kill();if(chrome&&chrome.exitCode===null)await Promise.race([once(chrome,"exit").catch(()=>{}),pause(2000)]);
 if(server.listening){server.closeAllConnections();await new Promise(r=>server.close(r));}await rm(profile,{recursive:true,force:true,maxRetries:3,retryDelay:200}).catch(()=>{});
}
