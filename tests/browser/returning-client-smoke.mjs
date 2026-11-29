// R2/R3/R4: verified alternate-origin browser relaunch and manually signaled rejoin.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtemp,readFile,rm,access} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {createServer} from "node:http";
import {once} from "node:events";
import {performance} from "node:perf_hooks";
import {createIdentity} from "../../src/identity/identity.mjs";
import {createRelease,verifyRelease} from "../../src/distribution/release.mjs";

const root=resolve(import.meta.dirname,"../..");
const routes=new Set(["/lab/webrtc/index.html","/lab/webrtc/style.css","/lab/webrtc/app.mjs","/src/identity/identity.mjs","/src/transport/session.mjs","/src/transport/benchmark.mjs","/src/discovery/contacts.mjs","/src/discovery/node.mjs","/src/discovery/introductions.mjs","/src/dna/manifest.mjs","/src/dna/replica.mjs","/src/dna/storage.mjs","/src/discovery/returning.mjs"]);
const mime={html:"text/html; charset=utf-8",css:"text/css; charset=utf-8",mjs:"text/javascript; charset=utf-8"};
const server=createServer(async(req,res)=>{
  const p=req.url==="/lab/webrtc/"?"/lab/webrtc/index.html":req.url;
  if(!routes.has(p)){res.writeHead(404);res.end();return}
  try{const data=await readFile(join(root,p));res.writeHead(200,{"Content-Type":mime[p.split(".").pop()],"Cache-Control":"no-store"});res.end(data)}
  catch{res.writeHead(500);res.end()}
});
let verifiedFiles=null,releaseWire=null;
const alternate=createServer((req,res)=>{
 if(req.url==="/release"&&releaseWire){res.writeHead(200,{"Content-Type":"application/json","Cache-Control":"no-store"});res.end(releaseWire);return}
 const p=req.url==="/lab/webrtc/"?"/lab/webrtc/index.html":req.url;
 if(!verifiedFiles?.has(p.slice(1))){res.writeHead(404).end();return}
 res.writeHead(200,{"Content-Type":mime[p.split(".").pop()],"Cache-Control":"no-store"});res.end(verifiedFiles.get(p.slice(1)));
});
async function stop(s){if(s.listening){s.closeAllConnections();await new Promise((resolve,reject)=>s.close(e=>e?reject(e):resolve()))}}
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
async function tab(url,browserContextId){
  const {targetId}=await cmd("Target.createTarget",{url:"about:blank",...(browserContextId?{browserContextId}:{})});
  const {sessionId}=await cmd("Target.attachToTarget",{targetId,flatten:true});
  await cmd("Page.enable",{},sessionId);await cmd("Runtime.enable",{},sessionId);
  await cmd("Page.navigate",{url},sessionId);
  await until(()=>evaluate(sessionId,"document.readyState==='complete' && !!document.getElementById('identity') && !document.getElementById('identity').disabled"),"UI load");
  return {targetId,sessionId};
}
async function connect(a,b){
 const offer=await evaluate(a,"globalThis.r2.peer.offer()");
 const answer=await evaluate(b,"globalThis.r2.peer.answer("+JSON.stringify(offer)+")");
 await evaluate(a,"globalThis.r2.peer.accept("+JSON.stringify(answer)+").then(()=>true)");
 await until(async()=>await evaluate(a,"r2.peer.state==='ready'")&&await evaluate(b,"r2.peer.state==='ready'"),"authenticated rejoin",40000);
 const rtt=await evaluate(a,"r2.peer.ping()");assert.ok(Number.isFinite(rtt)&&rtt>=0);return rtt;
}
async function init(s){
 return evaluate(s,`(async()=>{const {createIdentity}=await import('/src/identity/identity.mjs');const {PeerLab}=await import('/src/transport/session.mjs');const {DiscoveryNode}=await import('/src/discovery/node.mjs');const {DNAReplica}=await import('/src/dna/replica.mjs');const {signContact}=await import('/src/discovery/contacts.mjs');const {createPersistentDNA}=await import('/src/dna/manifest.mjs');const {exportRecovery}=await import('/src/discovery/returning.mjs');globalThis.r2={identity:await createIdentity(),PeerLab,DiscoveryNode,DNAReplica,signContact,createPersistentDNA,exportRecovery};return r2.identity.peerId})()`);
}
async function attach(s,id,serve){
 return evaluate(s,`(()=>{const m=r2;m.node=new m.DiscoveryNode(m.identity);m.node.attach(${JSON.stringify(id)},m.peer.protocol);m.replica=new m.DNAReplica(m.node,{serve:${serve}});return true})()`);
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
  const a= A.sessionId,b=B.sessionId;
  const oldId=await init(a),bootstrapId=await init(b);
  assert.notEqual(oldId,bootstrapId);
  const pin=await evaluate(b,`(async()=>{const m=r2;m.bundle=await m.createPersistentDNA(m.identity,[new Uint8Array([1,2,3]),new Uint8Array(768).fill(17)]);m.pin={genesis:m.identity.peerId,networkId:m.bundle.networkId};return m.pin})()`);
  const trust={pin,bootstrapPeerId:bootstrapId};
  await evaluate(a,`(()=>{r2.peer=new r2.PeerLab(r2.identity,${JSON.stringify(bootstrapId)});return true})()`);
  await evaluate(b,`(()=>{r2.peer=new r2.PeerLab(r2.identity,${JSON.stringify(oldId)});return true})()`);
  await connect(a,b);await attach(a,bootstrapId,false);await attach(b,oldId,true);
  await evaluate(b,"r2.replica.install(r2.bundle,r2.pin)");
  assert.equal(await evaluate(a,`r2.replica.replicate(${JSON.stringify(bootstrapId)},${JSON.stringify(pin)})`),pin.networkId);
  const contact=await evaluate(b,"r2.signContact(r2.identity,{seq:1,introduce:true})");
  const recovery=await evaluate(a,`r2.exportRecovery(r2.replica.bundle,${JSON.stringify(contact)},${JSON.stringify(trust)},{allow:()=>true,isRevoked:()=>false})`);
  const signer=await createIdentity(),files=new Map();
  for(const p of routes)files.set(p.slice(1),await readFile(join(root,p.slice(1)),"utf8"));
  const pack=await createRelease(signer,{networkId:pin.networkId,protocol:1,sequence:1,files});
  const policy={networkId:pin.networkId,signer:signer.peerId,protocol:1,minSequence:1,manifestId:pack.manifestId};
  releaseWire=pack.wire;
  alternate.listen(0,"127.0.0.1");await once(alternate,"listening");
  const alt="http://127.0.0.1:"+alternate.address().port;
  await cmd("Target.closeTarget",{targetId:A.targetId});
  await evaluate(b,"(()=>{r2.node.close();r2.peer.close();return true})()");
  await stop(server);await assert.rejects(fetch(url,{cache:"no-store",signal:AbortSignal.timeout(5000)}));
  const response=await fetch(alt+"/release",{cache:"no-store",signal:AbortSignal.timeout(5000)});assert.ok(response.ok);
  const recovered=await verifyRelease(await response.text(),policy);assert.deepEqual(recovered.files,files);
  verifiedFiles=recovered.files;
  const {browserContextId}=await cmd("Target.createBrowserContext");
  const C=await tab(alt+"/lab/webrtc/",browserContextId),c=C.sessionId;
  const negatives=await evaluate(c,`(async()=>{const {importRecovery}=await import('/src/discovery/returning.mjs');const w=${JSON.stringify(recovery)},t=${JSON.stringify(trust)},opts={allow:()=>true,isRevoked:()=>false};const reject=async(fn,pattern)=>{try{await fn();return false}catch(e){return pattern.test(e.message)}};const expired=await reject(()=>importRecovery(w,t,{...opts,now:Date.now()+60000}),/Expired/);const revoked=await reject(()=>importRecovery(w,t,{...opts,isRevoked:()=>true}),/revoked/);const broken=JSON.parse(w);const dna=JSON.parse(broken.dna);dna.chunks[0][1]="AAAA";broken.dna=JSON.stringify(dna);const tampered=await reject(()=>importRecovery(JSON.stringify(broken),t,opts),/Corrupt/);return {expired,revoked,tampered}})()`);
  assert.deepEqual(negatives,{expired:true,revoked:true,tampered:true});
  const newId=await evaluate(c,`(async()=>{const {prepareManualReturn}=await import('/src/discovery/returning.mjs');const {DiscoveryNode}=await import('/src/discovery/node.mjs');const {DNAReplica}=await import('/src/dna/replica.mjs');const x=await prepareManualReturn(${JSON.stringify(recovery)},${JSON.stringify(trust)},{allow:()=>true,isRevoked:()=>false});globalThis.r2={...x,DiscoveryNode,DNAReplica};return x.identity.peerId})()`);
  assert.notEqual(newId,oldId);assert.notEqual(newId,bootstrapId);
  const noBootstrap=await evaluate(c,`(()=>{const n=new r2.DiscoveryNode(r2.identity);try{n.query(${JSON.stringify(bootstrapId)});return false}catch(e){return /bootstrap/.test(e.message)}finally{n.close()}})()`);
  assert.equal(noBootstrap,true);
  await evaluate(b,`(()=>{r2.peer=new r2.PeerLab(r2.identity,${JSON.stringify(newId)});return true})()`);
  const rtt=await connect(c,b);await attach(c,bootstrapId,false);await attach(b,newId,true);
  await evaluate(b,"r2.replica.install(r2.bundle,r2.pin)");
  assert.equal(await evaluate(c,`r2.replica.replicate(${JSON.stringify(bootstrapId)},${JSON.stringify(pin)})`),pin.networkId);
  assert.equal(await evaluate(c,"r2.replica.bundle.chunks.size"),2);
  await assert.rejects(fetch(url,{cache:"no-store",signal:AbortSignal.timeout(5000)}));
  console.log(JSON.stringify({case:"R2-R5-browser-return",physicalHosts:1,browser:info.Browser,originalTabClosed:true,primaryStopped:true,alternateVerified:true,files:files.size,freshBrowserContext:true,newIdentity:true,manualSignaling:true,authenticated:true,verifiedChunks:2,rttMs:rtt,negative:negatives,noBootstrapRejected:noBootstrap,manifestId:pack.manifestId}));
  // R4a: distinguish fresh-client distribution failure from loaded-session continuity.
  await stop(alternate);
  for(const origin of [url,alt+"/lab/webrtc/"])await assert.rejects(fetch(origin,{cache:"no-store",signal:AbortSignal.timeout(5000)}));
  const cold=await cmd("Target.createBrowserContext");
  const coldResults=[];
  try{
    for(const origin of [url,alt+"/lab/webrtc/"]){
      const {targetId}=await cmd("Target.createTarget",{url:"about:blank",browserContextId:cold.browserContextId});
      try{
        const {sessionId}=await cmd("Target.attachToTarget",{targetId,flatten:true});
        await cmd("Page.enable",{},sessionId);await cmd("Runtime.enable",{},sessionId);
        await cmd("Network.enable",{},sessionId);
        await cmd("Network.setCacheDisabled",{cacheDisabled:true},sessionId);
        assert.equal(await evaluate(sessionId,"location.href"),"about:blank");
        const nav=await cmd("Page.navigate",{url:origin},sessionId);
        assert.match(nav.errorText??"",/ERR_CONNECTION_REFUSED/);
        await until(()=>evaluate(sessionId,"document.readyState==='complete' && !document.getElementById('identity')"),"cold-start error document");
        assert.equal(await evaluate(sessionId,"typeof globalThis.r2 === 'undefined'"),true);
        coldResults.push({navigationFailed:true,applicationControlAbsent:true,applicationStateAbsent:true});
      }finally{await cmd("Target.closeTarget",{targetId})}
    }
  }finally{await cmd("Target.disposeBrowserContext",{browserContextId:cold.browserContextId})}
  assert.equal(coldResults.length,2);
  const offlineOriginRtt=await evaluate(c,"r2.peer.ping()");
  assert.ok(Number.isFinite(offlineOriginRtt)&&offlineOriginRtt>=0);
  assert.equal(await evaluate(b,"r2.peer.state"),"ready");
  // Retain explicit proof that a loaded, verified replica can still be retrieved.
  assert.equal(await evaluate(c,`r2.replica.replicate(${JSON.stringify(bootstrapId)},${JSON.stringify(pin)})`),pin.networkId);
  assert.equal(await evaluate(c,"r2.replica.bundle.chunks.size"),2);
  console.log(JSON.stringify({case:"R4a-fresh-client-cold-start-boundary",physicalHosts:1,browser:info.Browser,primaryStopped:true,alternateStopped:true,freshIsolatedContext:true,cacheDisabled:true,noBootstrapSupplied:true,knownOriginsFailed:coldResults.length,loadedPeerSessionSurvived:true,verifiedDNAAfterOriginsStopped:true,rttMs:offlineOriginRtt,autonomousColdStart:false,externalDistributionStillRequired:true}));
  await cmd("Target.disposeBrowserContext",{browserContextId});
}catch(e){console.error(e.message);process.exitCode=1}
finally{
 ws?.close();for(const p of pending.values())clearTimeout(p.timer);
 chrome?.kill();if(chrome&&chrome.exitCode===null)await Promise.race([once(chrome,"exit").catch(()=>{}),pause(2000)]);
 await stop(server);await stop(alternate);await rm(profile,{recursive:true,force:true,maxRetries:3,retryDelay:200}).catch(()=>{});
}
