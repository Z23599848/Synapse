// P1-09a: real IndexedDB key persistence, concurrent provisioning and origin isolation.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtemp,readFile,rm,access} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {createServer} from "node:http";
import {once} from "node:events";
import {performance} from "node:perf_hooks";
import {createIdentity,verifySignal,ReplayGuard} from "../../src/identity/identity.mjs";

const root=resolve(import.meta.dirname,"../..");
const routes=new Set(["/lab/webrtc/index.html","/lab/webrtc/style.css","/lab/webrtc/app.mjs","/src/identity/identity.mjs","/src/identity/persistent.mjs","/src/transport/session.mjs","/src/transport/benchmark.mjs","/src/discovery/contacts.mjs","/src/discovery/node.mjs","/src/discovery/introductions.mjs","/src/dna/manifest.mjs","/src/dna/replica.mjs","/src/dna/storage.mjs","/src/discovery/routes.mjs","/src/discovery/capabilities.mjs"]);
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
try{
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const url="http://127.0.0.1:"+server.address().port+"/lab/webrtc/";
  chrome=spawn(exe,["--headless=new","--no-sandbox","--disable-dev-shm-usage","--no-first-run","--no-default-browser-check","--disable-background-networking","--remote-debugging-port=0","--user-data-dir="+profile,"about:blank"],{stdio:"ignore"});
  chrome.on("error",()=>{});
  const port=await until(async()=>{const p=(await readFile(join(profile,"DevToolsActivePort"),"utf8")).split("\n")[0];return /^\d+$/.test(p)?p:false},"DevTools port");
  const info=await (await fetch("http://127.0.0.1:"+port+"/json/version")).json();
  ws=new WebSocket(info.webSocketDebuggerUrl);await once(ws,"open");
  ws.addEventListener("message",e=>{const m=JSON.parse(e.data);const p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)});
  const A=await tab(url),B=await tab(url);
  const other=await createIdentity();
  const setup=session=>evaluate(session,`(async()=>{const i=await import('/src/identity/identity.mjs'),p=await import('/src/identity/persistent.mjs');globalThis.idlab={...i,...p,opts:{allow:()=>true},reject:async(fn,pattern)=>{try{await fn();return false}catch(e){return pattern.test(e.message)}}};return true})()`);
  await Promise.all([A,B].map(t=>setup(t.sessionId)));
  assert.equal(await evaluate(A.sessionId,`idlab.reject(()=>idlab.openPersistentIdentity(${JSON.stringify(other.peerId)},idlab.opts),/not provisioned/)`),true);
  assert.equal(await evaluate(A.sessionId,"idlab.reject(()=>idlab.provisionPersistentIdentity(),/consent/)"),true);
  const race=await Promise.all([A,B].map(t=>evaluate(t.sessionId,`(async()=>{try{const x=await idlab.provisionPersistentIdentity(idlab.opts);return {peerId:x.peerId,spki:x.spki}}catch(e){if(/already provisioned/.test(e.message))return null;throw e}})()`)));
  const winners=race.filter(Boolean);assert.equal(winners.length,1);
  const pin=winners[0].peerId,spki=winners[0].spki;
  await Promise.all([A,B].map(t=>cmd("Target.closeTarget",{targetId:t.targetId})));
  const C=await tab(url);await setup(C.sessionId);
  const checks=await evaluate(C.sessionId,`(async()=>{const s=idlab,pin=${JSON.stringify(pin)};const x=await s.openPersistentIdentity(pin,s.opts);const denied=await s.reject(()=>s.provisionPersistentIdentity(s.opts),/already provisioned/);const wrongPin=await s.reject(()=>s.openPersistentIdentity(${JSON.stringify(other.peerId)},s.opts),/fingerprint mismatch/);let calls=0;const consentRevoked=await s.reject(()=>s.openPersistentIdentity(pin,{allow:()=>++calls<3}),/consent/);const noExport=await s.reject(()=>crypto.subtle.exportKey("pkcs8",x.privateKey),/extractable/i);const now=Date.now();const body={role:"offer",sessionId:s.randomNonce(),senderPeerId:pin,recipientPeerId:${JSON.stringify(other.peerId)},issuedAtUtc:new Date(now).toISOString(),expiresAtUtc:new Date(now+60000).toISOString(),nonce:s.randomNonce(),offerDigest:"",sdp:"v=0 synthetic persistence test"};const wire=await s.signSignal(x,body,now);return {peerId:x.peerId,spki:x.spki,nonextractable:!x.privateKey.extractable,noExport,denied,wrongPin,consentRevoked,wire,now}})()`);
  assert.equal(checks.peerId,pin);assert.equal(checks.spki,spki);
  for(const k of ["nonextractable","noExport","denied","wrongPin","consentRevoked"])assert.equal(checks[k],true,k);
  const verified=await verifySignal(checks.wire,{peerId:pin,localPeerId:other.peerId,role:"offer"},new ReplayGuard(),checks.now);
  assert.equal(verified.body.senderPeerId,pin);
  // A distinct loopback origin uses the same files but cannot open the first origin's slot.
  const alternate=createServer((req,res)=>server.emit("request",req,res));
  try{
   alternate.listen(0,"127.0.0.1");await once(alternate,"listening");
   const D=await tab("http://127.0.0.1:"+alternate.address().port+"/lab/webrtc/");await setup(D.sessionId);
   assert.equal(await evaluate(D.sessionId,`idlab.reject(()=>idlab.openPersistentIdentity(${JSON.stringify(pin)},idlab.opts),/not provisioned/)`),true);
   await cmd("Target.closeTarget",{targetId:D.targetId});
  }finally{if(alternate.listening){alternate.closeAllConnections();await new Promise(r=>alternate.close(r))}}
  const corrupt=await evaluate(C.sessionId,`(async()=>{const s=idlab,pin=${JSON.stringify(pin)};const x=await s.openPersistentIdentity(pin,s.opts),wrong=await s.createIdentity();const write=(record,remove=false)=>new Promise((resolve,reject)=>{const req=indexedDB.open("synapse-lab-identity-v1",1);req.onerror=()=>reject(req.error);req.onsuccess=()=>{const db=req.result,tx=db.transaction("identity","readwrite",{durability:"strict"}),store=tx.objectStore("identity");if(remove)store.delete("local");else store.put(record,"local");tx.oncomplete=()=>{db.close();resolve()};tx.onabort=()=>{db.close();reject(tx.error)}}});await write({v:1,...x,privateKey:wrong.privateKey});const keyMismatch=await s.reject(()=>s.openPersistentIdentity(pin,s.opts),/keypair mismatch/);await write({v:2,...x});const schemaMismatch=await s.reject(()=>s.openPersistentIdentity(pin,s.opts),/stored identity/);await write({v:1,...x});const restored=(await s.openPersistentIdentity(pin,s.opts)).peerId===pin;await write(null,true);const missingSlot=await s.reject(()=>s.openPersistentIdentity(pin,s.opts),/missing stored identity/);return {keyMismatch,schemaMismatch,restored,missingSlot}})()`);
  assert.deepEqual(corrupt,{keyMismatch:true,schemaMismatch:true,restored:true,missingSlot:true});
  console.log(JSON.stringify({case:"P1-09a-persistent-identity",browser:info.Browser,physicalHosts:1,concurrentTabs:2,exactlyOneProvision:true,originalTabsClosed:true,sameOriginFingerprint:true,freshSignatureVerified:true,nonextractable:true,privateExportRejected:true,duplicateRejected:true,wrongPinRejected:true,consentRevoked:true,crossOriginIsolation:true,...corrupt,deviceReboot:false,deviceMigration:false}));
}catch(e){console.error(e.message);process.exitCode=1}
finally{
 ws?.close();for(const p of pending.values())clearTimeout(p.timer);
 chrome?.kill();if(chrome&&chrome.exitCode===null)await Promise.race([once(chrome,"exit").catch(()=>{}),pause(2000)]);
 if(server.listening){server.closeAllConnections();await new Promise(r=>server.close(r));}await rm(profile,{recursive:true,force:true,maxRetries:3,retryDelay:200}).catch(()=>{});
}
