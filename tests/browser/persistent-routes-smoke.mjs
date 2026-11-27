// SR-04b: actual Chromium IndexedDB route high-water marks, same-origin reload and concurrent handles.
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
const routes=new Set(["/lab/webrtc/index.html","/lab/webrtc/style.css","/lab/webrtc/app.mjs","/src/identity/identity.mjs","/src/transport/session.mjs","/src/transport/benchmark.mjs","/src/discovery/contacts.mjs","/src/discovery/node.mjs","/src/discovery/introductions.mjs","/src/dna/manifest.mjs","/src/dna/replica.mjs","/src/dna/storage.mjs","/src/discovery/routes.mjs","/src/discovery/capabilities.mjs","/src/discovery/capability-client.mjs","/src/discovery/provider-trust.mjs"]);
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
  const [local,peer]=await Promise.all([createIdentity(),createIdentity()]);
  const networkId=await digest(new TextEncoder().encode("SR-04b synthetic network"));
  const now=Date.now(),endpoint="https://provider.example/mailbox",scope={networkId,principal:local.peerId};
  const sign=(seq,endpoints)=>signRoute(peer,{networkId,seq,endpoints,now});
  const [first,withdrawal,conflict,newer,raceA,raceB]=await Promise.all([sign(1,[endpoint]),sign(2,[]),sign(2,[endpoint]),sign(3,[endpoint]),sign(4,[endpoint]),sign(4,[])]);
  const cfg={scope,now,endpoint,first,withdrawal,conflict,newer,raceA,raceB,peerId:peer.peerId};
  const setup=session=>evaluate(session,`(async()=>{const i=await import('/src/identity/identity.mjs'),r=await import('/src/discovery/routes.mjs'),p=await import('/src/discovery/provider-trust.mjs'),c=await import('/src/discovery/capabilities.mjs');const x=${JSON.stringify(cfg)};globalThis.sr={...x,...i,...r,...p,...c};sr.open=provision=>r.openPersistentRoutes({...x.scope,provision});sr.reject=async(fn,pattern)=>{try{await fn();return false}catch(e){return pattern.test(e.message)}};return true})()`);
  const A=await tab(url);await setup(A.sessionId);
  const initial=await evaluate(A.sessionId,`(async()=>{const s=sr;const missing=await s.reject(()=>s.open(false),/abort|open|missing/i);const guard=await s.open(true),cache=new s.RouteCache(s.scope.networkId,{ledger:guard});await cache.ingest(s.first,s.now);const active=!!cache.get(s.peerId,s.now);await cache.ingest(s.withdrawal,s.now);const withdrawn=cache.get(s.peerId,s.now)===null;const duplicateProvision=await s.reject(()=>s.open(true),/already provisioned/);guard.close();return {missing,active,withdrawn,duplicateProvision}})()`);
  assert.deepEqual(initial,{missing:true,active:true,withdrawn:true,duplicateProvision:true});
  await cmd("Target.closeTarget",{targetId:A.targetId});
  const B=await tab(url),C=await tab(url);await setup(B.sessionId);await setup(C.sessionId);
  const reopen=await evaluate(B.sessionId,`(async()=>{const s=sr;s.guard=await s.open(false);const cache=new s.RouteCache(s.scope.networkId,{ledger:s.guard});const stale=await s.reject(()=>cache.ingest(s.first,s.now),/Stale/);const conflict=await s.reject(()=>cache.ingest(s.conflict,s.now),/Conflicting/);const withdrawn=await s.reject(()=>s.guard.assertCurrent(s.withdrawal,{now:s.now}),/withdrawn/);const bad=JSON.parse(s.newer);bad.body.seq=999;const tampered=await s.reject(()=>cache.ingest(JSON.stringify(bad),s.now),/signature/);await cache.ingest(s.newer,s.now);await s.guard.assertCurrent(s.newer,{now:s.now});return {stale,conflict,withdrawn,tampered,reAdvertised:!!cache.get(s.peerId,s.now)}})()`);
  assert.deepEqual(reopen,{stale:true,conflict:true,withdrawn:true,tampered:true,reAdvertised:true});
  await evaluate(C.sessionId,"sr.open(false).then(x=>{sr.guard=x;return true})");
  const race=await Promise.all([B,C].map((t,k)=>evaluate(t.sessionId,`(async()=>{try{await sr.guard.observe(sr.${k===0?"raceA":"raceB"},{now:sr.now});return "accepted"}catch(e){if(/Conflicting/.test(e.message))return "conflict";throw e}})()`)));
  assert.deepEqual(race.sort(),["accepted","conflict"]);
  const checks=await evaluate(B.sessionId,`(async()=>{const s=sr;const wrongScope=await s.reject(()=>Promise.resolve().then(()=>s.guard.assertScope(s.scope.networkId,s.peerId)),/scope mismatch/);const other=await s.createIdentity();const missingScope=await s.reject(()=>s.openPersistentRoutes({...s.scope,principal:other.peerId}),/missing/);const g=await s.openPersistentRoutes({...s.scope,principal:other.peerId,provision:true});for(let k=0;k<32;k++){const id=await s.createIdentity();await g.observe(await s.signRoute(id,{networkId:s.scope.networkId,seq:1,endpoints:[],now:s.now}),{now:s.now})}const id=await s.createIdentity(),wire=await s.signRoute(id,{networkId:s.scope.networkId,seq:1,endpoints:[],now:s.now});const capacity=await s.reject(()=>g.observe(wire,{now:s.now}),/full/);const rollback=await s.reject(()=>g.observe(wire,{now:s.now-1}),/clock rollback/);g.close();return {wrongScope,missingScope,capacity,rollback}})()`);
  assert.deepEqual(checks,{wrongScope:true,missingScope:true,capacity:true,rollback:true});
  const policyChecks=await evaluate(B.sessionId,`(async()=>{const s=sr,[a,b,p]=await Promise.all([s.createIdentity(),s.createIdentity(),s.createIdentity()]);const networkId=s.scope.networkId,endpoint=s.endpoint;const g=await s.openPersistentRoutes({networkId,principal:a.peerId,provision:true});const route=await s.signRoute(b,{networkId,seq:1,endpoints:[endpoint]});const withdrawal=await s.signRoute(b,{networkId,seq:2,endpoints:[]});const acquire=()=>s.acquireFromApprovedRoute(a,route,{networkId,target:b.peerId,approve:()=>p.peerId,replay:s.capabilityReplay(),ledger:g});let requests=0,revoke=false;const token=s.encode64(crypto.getRandomValues(new Uint8Array(32))),original=globalThis.fetch;try{globalThis.fetch=async(url,init)=>{requests++;if(url!=="https://provider.example/capability")throw Error("Unexpected origin");const x=JSON.parse(init.body),grant=await s.issueCapability(p,x.request,x.route,{allow:()=>true,mint:()=>token,replay:s.capabilityReplay()});if(revoke)await g.observe(withdrawal);return new Response(grant,{status:200})};const unknown=await s.reject(acquire,/not current/);await g.observe(route);const accepted=(await acquire()).token===token;revoke=true;const during=await s.reject(acquire,/Stale/);const before=await s.reject(acquire,/Stale/);return {unknown,accepted,during,before,requests}}finally{globalThis.fetch=original;g.close()}})()`);
  assert.deepEqual(policyChecks,{unknown:true,accepted:true,during:true,before:true,requests:2});
  for(const t of [B,C])await evaluate(t.sessionId,"sr.guard.close()");
  const corrupt=await evaluate(B.sessionId,`(async()=>{const s=sr;await new Promise((resolve,reject)=>{const req=indexedDB.open("synapse-lab-route-history-v1",1);req.onerror=()=>reject(req.error);req.onsuccess=()=>{const db=req.result,tx=db.transaction("scopes","readwrite");tx.objectStore("scopes").put({v:1,high:"bad",rows:[]},JSON.stringify([s.scope.networkId,s.scope.principal]));tx.oncomplete=()=>{db.close();resolve()};tx.onabort=()=>{db.close();reject(tx.error)}}});return s.reject(()=>s.open(false),/Invalid or missing/)})()`);
  assert.equal(corrupt,true);
  console.log(JSON.stringify({case:"SR04b-persistent-route-withdrawal",browser:info.Browser,physicalHosts:1,originalTabClosed:true,sameOrigin:true,actualSignedRoutes:true,concurrentConflictRejected:true,corruptStateRejected:corrupt,...initial,...reopen,...checks,policyChecks,mockedProvider:true,deviceReboot:false,crossOrigin:false}));

}catch(e){console.error(e.message);process.exitCode=1}
finally{
 ws?.close();for(const p of pending.values())clearTimeout(p.timer);
 chrome?.kill();if(chrome&&chrome.exitCode===null)await Promise.race([once(chrome,"exit").catch(()=>{}),pause(2000)]);
 if(server.listening){server.closeAllConnections();await new Promise(r=>server.close(r));}await rm(profile,{recursive:true,force:true,maxRetries:3,retryDelay:200}).catch(()=>{});
}
