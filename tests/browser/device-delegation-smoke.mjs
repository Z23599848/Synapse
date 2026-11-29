// P1-09b: isolated Chromium contexts and real WebCrypto device delegation.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtemp,readFile,rm,access} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {createServer} from "node:http";
import {once} from "node:events";
import {performance} from "node:perf_hooks";

const root=resolve(import.meta.dirname,"../..");
const routes=new Set(["/lab/webrtc/index.html","/lab/webrtc/style.css","/lab/webrtc/app.mjs","/src/identity/identity.mjs","/src/identity/delegation.mjs","/src/identity/names.mjs","/src/transport/session.mjs","/src/transport/device-authorization.mjs","/src/transport/benchmark.mjs","/src/discovery/contacts.mjs","/src/discovery/node.mjs","/src/discovery/name-discovery.mjs","/src/discovery/name-lookup.mjs","/src/discovery/introductions.mjs","/src/dna/manifest.mjs","/src/dna/replica.mjs","/src/dna/storage.mjs","/src/discovery/routes.mjs","/src/discovery/capabilities.mjs"]);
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
async function tab(url,browserContextId){
  const {targetId}=await cmd("Target.createTarget",{url:"about:blank",browserContextId});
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
  // Four isolated browser contexts; private keys never leave their creating context.
  const contexts=await Promise.all(Array.from({length:4},()=>cmd("Target.createBrowserContext")));
  const [R,D,V,N]=await Promise.all(contexts.map(c=>tab(url,c.browserContextId)));
  const init=async t=>evaluate(t.sessionId,`(async()=>{const i=await import('/src/identity/identity.mjs'),d=await import('/src/identity/delegation.mjs');globalThis.lab={...i,...d,identity:await i.createIdentity(),allow:()=>true,reject:async(fn,re)=>{try{await fn();return false}catch(e){return re.test(e.message)}}};return {peerId:lab.identity.peerId,spki:lab.identity.spki,nonextractable:!lab.identity.privateKey.extractable}})()`);
  const [root,device,verifier,replacement]=await Promise.all([R,D,V,N].map(init));
  assert.equal(new Set([root,device,verifier,replacement].map(x=>x.peerId)).size,4);
  assert.ok([root,device,verifier,replacement].every(x=>x.nonextractable));
  const now=Date.now(),cfg={rootPeerId:root.peerId,scope:"device-auth",verifierPeerId:verifier.peerId};
  for(const t of [R,D,V,N])await evaluate(t.sessionId,`(()=>{lab.time=${now};lab.options={...${JSON.stringify(cfg)},clock:()=>lab.time,allow:lab.allow};return true})()`);
  const issue=(publicDevice,seq)=>evaluate(R.sessionId,`lab.issueDeviceAuthorization(lab.identity,{deviceSpki:${JSON.stringify(publicDevice.spki)},scope:"device-auth",seq:${JSON.stringify(seq)},allow:lab.allow,clock:()=>lab.time})`);
  const prepare=cert=>evaluate(V.sessionId,`(async()=>{lab.pending=await lab.prepareDeviceVerifier(${JSON.stringify(cert)},lab.options);return lab.pending.challenge})()`);
  const prove=(t,cert,challenge)=>evaluate(t.sessionId,`lab.proveDeviceAuthorization(lab.identity,${JSON.stringify(cert)},${JSON.stringify(challenge)},lab.options)`);
  const accept=proof=>evaluate(V.sessionId,`lab.pending.verify(${JSON.stringify(proof)})`);
  const cert=await issue(device,1),challenge=await prepare(cert),proof=await prove(D,cert,challenge);
  const result=await accept(proof);
  assert.equal(result.root,root.peerId);assert.equal(result.device,device.peerId);assert.equal(result.seq,1);
  assert.equal(await evaluate(V.sessionId,`lab.reject(()=>lab.pending.verify(${JSON.stringify(proof)}),/already used/)`),true);
  assert.equal(await evaluate(V.sessionId,`lab.reject(()=>lab.verifyDeviceAuthorization(${JSON.stringify(cert)},{...lab.options,rootPeerId:${JSON.stringify(replacement.peerId)}}),/Unexpected root/)`),true);
  const fresh=await prepare(cert);
  assert.equal(await evaluate(V.sessionId,`lab.reject(()=>lab.pending.verify(${JSON.stringify(proof)}),/binding/)`),true);
  assert.equal(await evaluate(V.sessionId,`lab.reject(()=>lab.pending.verify("invalid"),/already used/)`),true);
  const expChallenge=await prepare(cert),expProof=await prove(D,cert,expChallenge);
  await evaluate(V.sessionId,"lab.time+=15000");
  assert.equal(await evaluate(V.sessionId,`lab.reject(()=>lab.pending.verify(${JSON.stringify(expProof)}),/lifetime/)`),true);
  await evaluate(V.sessionId,`lab.time=${now}`);
  const nextCert=await issue(replacement,2),nextChallenge=await prepare(nextCert);
  assert.equal(await evaluate(D.sessionId,`lab.reject(()=>lab.proveDeviceAuthorization(lab.identity,${JSON.stringify(nextCert)},${JSON.stringify(nextChallenge)},lab.options),/Wrong device/)`),true);
  const nextProof=await prove(N,nextCert,nextChallenge),next=await accept(nextProof);
  assert.equal(next.root,root.peerId);assert.equal(next.device,replacement.peerId);assert.equal(next.seq,2);
  const oldStillValid=await evaluate(V.sessionId,`lab.verifyDeviceAuthorization(${JSON.stringify(cert)},lab.options).then(c=>c.body.device===${JSON.stringify(device.peerId)})`);
  assert.equal(oldStillValid,true);
  const denied=await evaluate(N.sessionId,`lab.reject(()=>lab.proveDeviceAuthorization(lab.identity,${JSON.stringify(nextCert)},${JSON.stringify(nextChallenge)},{...lab.options,allow:()=>false}),/consent/)`);
  assert.equal(denied,true);
  // P1-09c.1: two same-origin tabs, strict persistent ledger and cross-tab withdrawal.
  const V2=await tab(url,contexts[2].browserContextId);
  await init(V2);
  const configure=async(t,time)=>evaluate(t.sessionId,`(()=>{lab.time=${time};lab.options={...${JSON.stringify(cfg)},clock:()=>lab.time,allow:lab.allow};return true})()`);
  await configure(V2,now);
  const openLedger=(t,provision)=>evaluate(t.sessionId,`(async()=>{lab.ledger=await lab.openPersistentDeviceLedger({...lab.options,provision:${provision}});return true})()`);
  const provisioned=await Promise.all([V,V2].map(async t=>{
    try{return await openLedger(t,true)}
    catch(e){assert.match(e.message,/already provisioned/);return false}
  }));
  assert.equal(provisioned.filter(Boolean).length,1);
  await Promise.all([V,V2].filter((_,i)=>!provisioned[i]).map(t=>openLedger(t,false)));
  const observe=(t,method,w,scope="device-auth")=>evaluate(t.sessionId,`lab.ledger[${JSON.stringify(method)}](${JSON.stringify(w)},{...lab.options,scope:${JSON.stringify(scope)}})`);
  const rejectObserve=(t,method,w,re,scope="device-auth")=>evaluate(t.sessionId,`lab.reject(()=>lab.ledger[${JSON.stringify(method)}](${JSON.stringify(w)},{...lab.options,scope:${JSON.stringify(scope)}}),new RegExp(${JSON.stringify(re)}))`);
  await observe(V,"observeAuthorization",cert);
  assert.equal((await observe(V2,"assertCurrent",cert)).body.seq,1);
  const ledgerPrepare=(t,w)=>evaluate(t.sessionId,`(async()=>{lab.pending=await lab.prepareDeviceVerifier(${JSON.stringify(w)},{...lab.options,ledger:lab.ledger});return lab.pending.challenge})()`);
  const ledgerChallenge=await ledgerPrepare(V,cert),ledgerProof=await prove(D,cert,ledgerChallenge);
  const withdrawal=await evaluate(R.sessionId,`lab.issueDeviceWithdrawal(lab.identity,{devicePeerId:${JSON.stringify(device.peerId)},scope:"device-auth",seq:2,allow:lab.allow,clock:()=>lab.time})`);
  // Regardless of transaction order, old authorization cannot win over a higher sequence withdrawal.
  await Promise.all([
    observe(V2,"observeWithdrawal",withdrawal),
    observe(V,"observeAuthorization",cert).catch(e=>{assert.match(e.message,/Stale device sequence/)})
  ]);
  assert.equal(await evaluate(V.sessionId,`lab.reject(()=>lab.pending.verify(${JSON.stringify(ledgerProof)}),/Stale device sequence/)`),true);
  assert.equal(await evaluate(V.sessionId,`lab.reject(()=>lab.prepareDeviceVerifier(${JSON.stringify(cert)},{...lab.options,ledger:lab.ledger}),/Stale device sequence/)`),true);
  const conflicting=await issue(device,2);
  assert.equal(await rejectObserve(V,"observeAuthorization",conflicting,"Conflicting device sequence"),true);
  assert.equal((await observe(V,"observeWithdrawal",withdrawal)).withdrawn,true);
  const profileCert=await evaluate(R.sessionId,`lab.issueDeviceAuthorization(lab.identity,{deviceSpki:${JSON.stringify(device.spki)},scope:"profile-sign",seq:1,allow:lab.allow,clock:()=>lab.time})`);
  await observe(V,"observeAuthorization",profileCert,"profile-sign");
  assert.equal((await observe(V2,"assertCurrent",profileCert,"profile-sign")).body.scope,"profile-sign");
  assert.equal(await evaluate(N.sessionId,`lab.reject(()=>lab.openPersistentDeviceLedger({...lab.options,provision:false}),/not provisioned|missing device ledger state/i)`),true);
  await Promise.all([V,V2].map(t=>evaluate(t.sessionId,"lab.ledger.close();true")));
  await Promise.all([V,V2].map(t=>cmd("Target.closeTarget",{targetId:t.targetId})));
  const V3=await tab(url,contexts[2].browserContextId);
  await init(V3);await configure(V3,now);await openLedger(V3,false);
  assert.equal(await rejectObserve(V3,"assertCurrent",cert,"Stale device sequence"),true);
  assert.equal((await observe(V3,"assertCurrent",profileCert,"profile-sign")).body.seq,1);
  const later=now+3600001;
  await Promise.all([R,D,V3].map(t=>configure(t,later)));
  const staleFresh=await issue(device,1);
  assert.equal(await rejectObserve(V3,"observeAuthorization",staleFresh,"Stale device sequence"),true);
  assert.equal((await observe(V3,"observeWithdrawal",withdrawal)).withdrawn,true);
  const restored=await issue(device,3);
  await observe(V3,"observeAuthorization",restored);
  const restoredChallenge=await ledgerPrepare(V3,restored),restoredProof=await prove(D,restored,restoredChallenge);
  const restoredResult=await evaluate(V3.sessionId,`lab.pending.verify(${JSON.stringify(restoredProof)})`);
  assert.equal(restoredResult.seq,3);assert.equal(restoredResult.device,device.peerId);
  assert.equal(await rejectObserve(V3,"observeWithdrawal",withdrawal,"Stale device sequence"),true);
  await evaluate(V3.sessionId,"lab.ledger.close();true");
  console.log(JSON.stringify({case:"P1-09c.1-persistent-device-withdrawal",browser:info.Browser,physicalHosts:1,independentContexts:4,sameOriginTabs:2,concurrentProvisionOneWinner:true,sharedLedger:true,concurrentStaleAuthorizationCannotOverrideWithdrawal:true,pendingProofRejected:true,newChallengeRejected:true,equalSequenceConflictRejected:true,idempotentWithdrawal:true,scopeIsolation:true,independentContextDenied:true,closedBothTabsAndReopened:true,withdrawalBeyondCertificateExpiry:true,higherSequenceReauthorization:true,staleWithdrawalRejected:true,syntheticVerifierPin:true,globalRevocation:false}));

  // P1-09d: public name wires from distinct root contexts; no connection or trust implied.
  const nameNetwork=verifier.peerId;
  for(const t of [R,N,V3])await evaluate(t.sessionId,`(async()=>{lab.names=await import('/src/identity/names.mjs');lab.nameOpts={networkId:${JSON.stringify(nameNetwork)},clock:()=>${now},allow:lab.allow};return true})()`);
  await evaluate(V3.sessionId,"lab.nameTable=new lab.names.ScopedNameTable(lab.nameOpts);true");
  const issueName=(t,name,seq)=>evaluate(t.sessionId,`lab.names.issueNameRecord(lab.identity,{...lab.nameOpts,name:${JSON.stringify(name)},seq:${seq}})`);
  const seeName=(w,owner)=>evaluate(V3.sessionId,`lab.nameTable.observe(${JSON.stringify(w)},{rootPeerId:${JSON.stringify(owner.peerId)}})`);
  const resolveName=name=>evaluate(V3.sessionId,`lab.nameTable.resolve(${JSON.stringify(name)})`);
  const nameA=await issueName(R,"shared",1),nameB=await issueName(N,"shared",1);
  await seeName(nameA,root);await seeName(nameB,replacement);
  assert.deepEqual(await resolveName("shared"),{status:"ambiguous",roots:[root.peerId,replacement.peerId].sort()});
  const renamed=await issueName(R,"genesis",2);await seeName(renamed,root);
  assert.deepEqual(await resolveName("shared"),{status:"single-candidate",roots:[replacement.peerId]});
  assert.equal(await evaluate(V3.sessionId,`lab.reject(()=>lab.nameTable.observe(${JSON.stringify(nameA)},{rootPeerId:${JSON.stringify(root.peerId)}}),/Stale name sequence/)`),true);
  const released=await issueName(N,"",2);await seeName(released,replacement);
  assert.equal((await resolveName("shared")).status,"not-found");
  assert.equal((await resolveName("genesis")).status,"single-candidate");
  assert.equal(await evaluate(V3.sessionId,`lab.reject(()=>lab.nameTable.observe(${JSON.stringify(renamed)},{rootPeerId:${JSON.stringify(replacement.peerId)}}),/Unexpected name network or root/)`),true);
  await evaluate(V3.sessionId,"lab.nameTable.close();true");
  console.log(JSON.stringify({case:"P1-09d-scoped-names",browser:info.Browser,physicalHosts:1,rootContexts:2,publicWireOnly:true,collisionAmbiguous:true,rename:true,staleRejected:true,withdrawal:true,wrongRootRejected:true,globalUniqueness:false,transportAuthorization:false}));
  // P1-09e.1: independently pinned verifier's actual key, real signed WebRTC, strict local ledger.
  const liveVerifier=await evaluate(V3.sessionId,"lab.identity.peerId");
  await evaluate(V3.sessionId,`(async()=>{lab.transport=await import('/src/transport/device-authorization.mjs');lab.session=await import('/src/transport/session.mjs');lab.transportOpts={rootPeerId:${JSON.stringify(root.peerId)},certificate:${JSON.stringify(restored)},clock:()=>lab.time,allow:lab.allow};lab.transportLedger=await lab.openPersistentDeviceLedger({rootPeerId:lab.transportOpts.rootPeerId,verifierPeerId:lab.identity.peerId,provision:true,allow:lab.allow});lab.transportOpts.ledger=lab.transportLedger;await lab.transportLedger.observeAuthorization(lab.transportOpts.certificate,{scope:"device-auth",clock:lab.transportOpts.clock,allow:lab.allow});return true})()`);
  assert.equal(await evaluate(V3.sessionId,`lab.reject(()=>lab.transport.createDeviceAuthorizedPeer(lab.identity,${JSON.stringify(replacement.peerId)},lab.transportOpts),/does not match transport pin/)`),true);
  await evaluate(V3.sessionId,`(async()=>{lab.authorizedPeer=await lab.transport.createDeviceAuthorizedPeer(lab.identity,${JSON.stringify(device.peerId)},lab.transportOpts);return true})()`);
  await evaluate(D.sessionId,`(async()=>{const {PeerLab}=await import('/src/transport/session.mjs');lab.remotePeer=new PeerLab(lab.identity,${JSON.stringify(liveVerifier)});return true})()`);
  const deviceOffer=await evaluate(V3.sessionId,"lab.authorizedPeer.offer()");
  const deviceAnswer=await evaluate(D.sessionId,`lab.remotePeer.answer(${JSON.stringify(deviceOffer)})`);
  await evaluate(V3.sessionId,`lab.authorizedPeer.accept(${JSON.stringify(deviceAnswer)}).then(()=>true)`);
  await until(()=>evaluate(V3.sessionId,"lab.authorizedPeer.state==='ready'"),"authorized transport ready");
  await until(()=>evaluate(D.sessionId,"lab.remotePeer.state==='ready'"),"remote transport ready");
  const devicePing=await evaluate(V3.sessionId,"lab.authorizedPeer.ping()");
  assert.ok(Number.isFinite(devicePing)&&devicePing>=0);
  const deviceWithdrawal=await evaluate(R.sessionId,`lab.issueDeviceWithdrawal(lab.identity,{devicePeerId:${JSON.stringify(device.peerId)},scope:"device-auth",seq:4,allow:lab.allow,clock:()=>lab.time})`);
  await evaluate(V3.sessionId,`lab.transportLedger.observeWithdrawal(${JSON.stringify(deviceWithdrawal)},{scope:"device-auth",clock:lab.transportOpts.clock,allow:lab.allow}).then(()=>true)`);
  assert.equal(await evaluate(V3.sessionId,"lab.reject(()=>lab.authorizedPeer.ping(),/Stale device sequence/)"),true);
  assert.equal(await evaluate(V3.sessionId,"lab.authorizedPeer.closed"),true);
  assert.equal(await evaluate(V3.sessionId,`lab.reject(()=>lab.transport.createDeviceAuthorizedPeer(lab.identity,${JSON.stringify(device.peerId)},lab.transportOpts),/Stale device sequence/)`),true);
  await evaluate(V3.sessionId,"lab.transportLedger.close();true");
  await evaluate(D.sessionId,"lab.remotePeer.close();true");
  console.log(JSON.stringify({case:"P1-09e.1-device-authorized-transport",browser:info.Browser,physicalHosts:1,realWebRTC:true,realIndexedDB:true,actualVerifierPin:true,wrongDeviceDenied:true,authorizedPing:true,observedWithdrawalBlocksNextPing:true,closedOnDenial:true,reconnectDenied:true,globalRevocation:false,perFrameEnforcement:false}));
  // P1-09e.2: reauthorize with higher sequence, then withdraw while the real link is idle.
  const monitorCert=await issue(device,5);
  await evaluate(V3.sessionId,`(async()=>{lab.transportLedger=await lab.openPersistentDeviceLedger({rootPeerId:lab.transportOpts.rootPeerId,verifierPeerId:lab.identity.peerId,provision:false,allow:lab.allow});lab.transportOpts={...lab.transportOpts,certificate:${JSON.stringify(monitorCert)},ledger:lab.transportLedger,monitor:{intervalMs:500,timeoutMs:2000}};await lab.transportLedger.observeAuthorization(lab.transportOpts.certificate,{scope:"device-auth",clock:lab.transportOpts.clock,allow:lab.allow});lab.monitoredPeer=await lab.transport.createDeviceAuthorizedPeer(lab.identity,${JSON.stringify(device.peerId)},lab.transportOpts);return true})()`);
  await evaluate(D.sessionId,`(async()=>{const {PeerLab}=await import('/src/transport/session.mjs');lab.monitorRemote=new PeerLab(lab.identity,${JSON.stringify(liveVerifier)});return true})()`);
  const monitorOffer=await evaluate(V3.sessionId,"lab.monitoredPeer.offer()");
  const monitorAnswer=await evaluate(D.sessionId,`lab.monitorRemote.answer(${JSON.stringify(monitorOffer)})`);
  await evaluate(V3.sessionId,`lab.monitoredPeer.accept(${JSON.stringify(monitorAnswer)}).then(()=>true)`);
  await until(()=>evaluate(V3.sessionId,"lab.monitoredPeer.state==='ready'"),"monitored transport ready");
  await until(()=>evaluate(D.sessionId,"lab.monitorRemote.state==='ready'"),"monitored remote ready");
  await pause(1100);
  assert.equal(await evaluate(V3.sessionId,"lab.monitoredPeer.state"),"ready");
  const idleWithdrawal=await evaluate(R.sessionId,`lab.issueDeviceWithdrawal(lab.identity,{devicePeerId:${JSON.stringify(device.peerId)},scope:"device-auth",seq:6,allow:lab.allow,clock:()=>lab.time})`);
  const visibility=await evaluate(V3.sessionId,"document.visibilityState");
  await evaluate(V3.sessionId,`lab.transportLedger.observeWithdrawal(${JSON.stringify(idleWithdrawal)},{scope:"device-auth",clock:lab.transportOpts.clock,allow:lab.allow}).then(()=>{lab.withdrawalObservedAt=performance.now();return true})`);
  const idleStart=performance.now();
  await until(()=>evaluate(V3.sessionId,"lab.monitoredPeer.closed"),"idle monitor closed");
  const localObservedMs=Math.round(performance.now()-idleStart);
  assert.match(await evaluate(V3.sessionId,"lab.monitoredPeer.closeReason"),/Device transport authorization denied/);
  await until(()=>evaluate(D.sessionId,"lab.monitorRemote.closed||lab.monitorRemote.channel?.readyState==='closed'"),"idle remote channel terminated");
  const remoteObservedMs=Math.round(performance.now()-idleStart);
  await evaluate(V3.sessionId,"lab.transportLedger.close();true");
  await evaluate(D.sessionId,"lab.monitorRemote.close();true");
  console.log(JSON.stringify({case:"P1-09e.2-live-device-authorization",browser:info.Browser,physicalHosts:1,realWebRTC:true,realIndexedDB:true,intervalMs:500,timeoutMs:2000,visibility,healthyIdleLink:true,withdrawalObserved:true,localClosedWithoutApiCall:true,remoteTerminated:true,localObservedMs,remoteObservedMs,globalRevocation:false,perFrameEnforcement:false}));
  // P1-09e.3a: no periodic monitor; incoming frame triggers exact ledger check.
  const frameCert=await issue(device,7);
  await evaluate(V3.sessionId,`(async()=>{lab.transportLedger=await lab.openPersistentDeviceLedger({rootPeerId:lab.transportOpts.rootPeerId,verifierPeerId:lab.identity.peerId,provision:false,allow:lab.allow});lab.transportOpts={...lab.transportOpts,certificate:${JSON.stringify(frameCert)},ledger:lab.transportLedger,monitor:null,inbound:{timeoutMs:1000}};await lab.transportLedger.observeAuthorization(lab.transportOpts.certificate,{scope:"device-auth",clock:lab.transportOpts.clock,allow:lab.allow});lab.framePeer=await lab.transport.createDeviceAuthorizedPeer(lab.identity,${JSON.stringify(device.peerId)},lab.transportOpts);return true})()`);
  await evaluate(D.sessionId,`(async()=>{const {PeerLab}=await import('/src/transport/session.mjs');lab.frameRemote=new PeerLab(lab.identity,${JSON.stringify(liveVerifier)});return true})()`);
  const frameOffer=await evaluate(V3.sessionId,"lab.framePeer.offer()");
  const frameAnswer=await evaluate(D.sessionId,`lab.frameRemote.answer(${JSON.stringify(frameOffer)})`);
  await evaluate(V3.sessionId,`lab.framePeer.accept(${JSON.stringify(frameAnswer)}).then(()=>true)`);
  await until(()=>evaluate(V3.sessionId,"lab.framePeer.state==='ready'"),"inbound gated transport ready");
  await until(()=>evaluate(D.sessionId,"lab.frameRemote.state==='ready'"),"inbound gated remote ready");
  const framePing=await evaluate(D.sessionId,"lab.frameRemote.ping()");
  assert.ok(Number.isFinite(framePing)&&framePing>=0);
  assert.equal(await evaluate(V3.sessionId,"lab.framePeer.protocol.receivedPings"),1);
  const frameWithdrawal=await evaluate(R.sessionId,`lab.issueDeviceWithdrawal(lab.identity,{devicePeerId:${JSON.stringify(device.peerId)},scope:"device-auth",seq:8,allow:lab.allow,clock:()=>lab.time})`);
  await evaluate(V3.sessionId,`lab.transportLedger.observeWithdrawal(${JSON.stringify(frameWithdrawal)},{scope:"device-auth",clock:lab.transportOpts.clock,allow:lab.allow}).then(()=>true)`);
  assert.equal(await evaluate(V3.sessionId,"lab.framePeer.state"),"ready");
  assert.equal(await evaluate(D.sessionId,"lab.frameRemote.ping().then(()=>false,()=>true)"),true);
  await until(()=>evaluate(V3.sessionId,"lab.framePeer.closed"),"inbound withdrawal closed");
  assert.equal(await evaluate(V3.sessionId,"lab.framePeer.protocol.receivedPings"),1);
  assert.equal(await evaluate(D.sessionId,"lab.frameRemote.protocol.samples.length"),1);
  await evaluate(V3.sessionId,"lab.transportLedger.close();true");
  await evaluate(D.sessionId,"lab.frameRemote.close();true");
  console.log(JSON.stringify({case:"P1-09e.3a-inbound-device-authorization",browser:info.Browser,physicalHosts:1,realWebRTC:true,realIndexedDB:true,monitorDisabled:true,authorizedRemotePing:true,withdrawalBeforeIncomingFrame:true,deniedPingNotDispatched:true,noSecondPong:true,closedOnDenial:true,authorizedPingRttMs:framePing,globalRevocation:false,outboundPerFrameEnforcement:false}));
  // P1-09e.3b: direct outbound protocol send requires current device authorization.
  const outCert=await issue(device,9);
  await evaluate(V3.sessionId,`(async()=>{lab.transportLedger=await lab.openPersistentDeviceLedger({rootPeerId:lab.transportOpts.rootPeerId,verifierPeerId:lab.identity.peerId,provision:false,allow:lab.allow});lab.transportOpts={...lab.transportOpts,certificate:${JSON.stringify(outCert)},ledger:lab.transportLedger,monitor:null,inbound:null,outbound:{timeoutMs:1000}};await lab.transportLedger.observeAuthorization(lab.transportOpts.certificate,{scope:"device-auth",clock:lab.transportOpts.clock,allow:lab.allow});lab.outPeer=await lab.transport.createDeviceAuthorizedPeer(lab.identity,${JSON.stringify(device.peerId)},lab.transportOpts);return true})()`);
  await evaluate(D.sessionId,`(async()=>{const {PeerLab}=await import('/src/transport/session.mjs');lab.outRemote=new PeerLab(lab.identity,${JSON.stringify(liveVerifier)});return true})()`);
  const outOffer=await evaluate(V3.sessionId,"lab.outPeer.offer()");
  const outAnswer=await evaluate(D.sessionId,`lab.outRemote.answer(${JSON.stringify(outOffer)})`);
  await evaluate(V3.sessionId,`lab.outPeer.accept(${JSON.stringify(outAnswer)}).then(()=>true)`);
  await until(()=>evaluate(V3.sessionId,"lab.outPeer.state==='ready'"),"outbound transport ready");
  await until(()=>evaluate(D.sessionId,"lab.outRemote.state==='ready'"),"outbound remote ready");
  const outPing=await evaluate(V3.sessionId,"lab.outPeer.protocol.ping()");
  assert.ok(Number.isFinite(outPing)&&outPing>=0);
  assert.equal(await evaluate(D.sessionId,"lab.outRemote.protocol.receivedPings"),1);
  const outWithdrawal=await evaluate(R.sessionId,`lab.issueDeviceWithdrawal(lab.identity,{devicePeerId:${JSON.stringify(device.peerId)},scope:"device-auth",seq:10,allow:lab.allow,clock:()=>lab.time})`);
  await evaluate(V3.sessionId,`lab.transportLedger.observeWithdrawal(${JSON.stringify(outWithdrawal)},{scope:"device-auth",clock:lab.transportOpts.clock,allow:lab.allow}).then(()=>true)`);
  assert.equal(await evaluate(V3.sessionId,"lab.outPeer.state"),"ready");
  assert.equal(await evaluate(V3.sessionId,"lab.reject(()=>lab.outPeer.protocol.ping(),/Stale device sequence/)"),true);
  await until(()=>evaluate(V3.sessionId,"lab.outPeer.closed"),"outbound withdrawal closed");
  assert.equal(await evaluate(D.sessionId,"lab.outRemote.protocol.receivedPings"),1);
  await evaluate(V3.sessionId,"lab.transportLedger.close();true");
  await evaluate(D.sessionId,"lab.outRemote.close();true");
  console.log(JSON.stringify({case:"P1-09e.3b-outbound-device-authorization",browser:info.Browser,physicalHosts:1,realWebRTC:true,realIndexedDB:true,monitorDisabled:true,inboundGateDisabled:true,authorizedDirectPing:true,withdrawalBeforeOutgoingFrame:true,deniedPingNotDelivered:true,closedOnDenial:true,authorizedPingRttMs:outPing,globalRevocation:false}));
  // P1-09e.4: paired local-gate configurations, same keys/ledger, reversed order.
  // Direct protocol ping isolates frame gates from wrapper operation checks.
  const benchCert=await issue(device,11);
  await evaluate(V3.sessionId,`(async()=>{lab.transportLedger=await lab.openPersistentDeviceLedger({rootPeerId:lab.transportOpts.rootPeerId,verifierPeerId:lab.identity.peerId,provision:false,allow:lab.allow});lab.transportOpts={...lab.transportOpts,certificate:${JSON.stringify(benchCert)},ledger:lab.transportLedger,monitor:null,inbound:null,outbound:null};await lab.transportLedger.observeAuthorization(lab.transportOpts.certificate,{scope:"device-auth",clock:lab.transportOpts.clock,allow:lab.allow});lab.bench=await import('/src/transport/benchmark.mjs');const original=lab.transportLedger.assertCurrent.bind(lab.transportLedger);lab.benchChecks=[];lab.transportLedger.assertCurrent=async(...args)=>{const start=performance.now();try{return await original(...args)}finally{lab.benchChecks.push(performance.now()-start)}};return true})()`);
  await evaluate(D.sessionId,"import('/src/transport/benchmark.mjs').then(m=>{lab.bench=m;return true})");
  const modes=[{mode:"boundary",inbound:null,outbound:null,checks:0},{mode:"inbound",inbound:{timeoutMs:1000},outbound:null,checks:1},{mode:"outbound",inbound:null,outbound:{timeoutMs:1000},checks:1},{mode:"both",inbound:{timeoutMs:1000},outbound:{timeoutMs:1000},checks:2}];
  const benchResults=[];
  for(let repeat=0;repeat<2;repeat++){
    for(const mode of repeat===0?modes:[...modes].reverse()){
      await evaluate(V3.sessionId,`(async()=>{lab.benchPeer=await lab.transport.createDeviceAuthorizedPeer(lab.identity,${JSON.stringify(device.peerId)},{...lab.transportOpts,inbound:${JSON.stringify(mode.inbound)},outbound:${JSON.stringify(mode.outbound)}});return true})()`);
      await evaluate(D.sessionId,`(async()=>{const {PeerLab}=await import('/src/transport/session.mjs');lab.benchPeer=new PeerLab(lab.identity,${JSON.stringify(liveVerifier)});return true})()`);
      try{
        const offer=await evaluate(V3.sessionId,"lab.benchPeer.offer()");
        const answer=await evaluate(D.sessionId,`lab.benchPeer.answer(${JSON.stringify(offer)})`);
        await evaluate(V3.sessionId,`lab.benchPeer.accept(${JSON.stringify(answer)}).then(()=>true)`);
        await until(()=>evaluate(V3.sessionId,"lab.benchPeer.state==='ready'"),"benchmark verifier ready");
        await until(()=>evaluate(D.sessionId,"lab.benchPeer.state==='ready'"),"benchmark remote ready");
        const measured={};
        const directions=repeat===0?[["local",V3],["remote",D]]:[["remote",D],["local",V3]];
        for(const [direction,t] of directions){
          await evaluate(t.sessionId,"lab.bench.measure({ping:()=>lab.benchPeer.protocol.ping(),max:5})");
          await evaluate(V3.sessionId,"lab.benchChecks.length=0;true");
          const run=await evaluate(t.sessionId,"(async()=>{const start=performance.now();const result=await lab.bench.measure({ping:()=>lab.benchPeer.protocol.ping(),max:20});return {...result,elapsedMs:performance.now()-start}})()");
          const checks=await evaluate(V3.sessionId,"lab.benchChecks.slice()");
          assert.equal(run.samples.length,20);assert.equal(run.stopped,false);
          assert.equal(checks.length,20*mode.checks);
          assert.ok(checks.every(n=>Number.isFinite(n)&&n>=0));
          assert.ok(Number.isFinite(run.elapsedMs)&&run.elapsedMs>=0);
          measured[direction]={...run,checkCount:checks.length,checkElapsedMs:checks};
        }
        benchResults.push({repeat:repeat+1,mode:mode.mode,...measured});
      }finally{
        await evaluate(V3.sessionId,"lab.benchPeer.close();true");
        await evaluate(D.sessionId,"lab.benchPeer.close();true");
      }
    }
  }
  assert.equal(benchResults.length,8);
  await evaluate(V3.sessionId,"lab.transportLedger.close();true");
  console.log(JSON.stringify({case:"P1-09e.4-authorization-overhead",browser:info.Browser,physicalHosts:1,realWebRTC:true,realIndexedDB:true,oneSidedGates:true,monitorDisabled:true,wrapperPingBypassed:true,warmupPerDirection:5,measuredPerDirection:20,repeats:2,orderReversed:true,verifierVisibility:await evaluate(V3.sessionId,"document.visibilityState"),remoteVisibility:await evaluate(D.sessionId,"document.visibilityState"),results:benchResults,cpuEnergyMeasured:false}));
  // P1-09f: persistent signed name records in two same-origin tabs, then reopen both.
  const durableOpts={networkId:nameNetwork,verifierPeerId:liveVerifier};
  const openNames=(t,provision)=>evaluate(t.sessionId,`(async()=>{const n=await import('/src/identity/names.mjs');globalThis.durableNames=await n.openPersistentNameTable({...${JSON.stringify(durableOpts)},provision:${provision},allow:()=>true,clock:()=>${now}});return true})()`);
  // Explicit scope uses the verifier pin, not a claim that the new tab owns its private key.
  const V4=await tab(url,contexts[2].browserContextId);
  await openNames(V3,true);await openNames(V4,false);
  const seeDurable=(t,w,owner)=>evaluate(t.sessionId,`durableNames.observe(${JSON.stringify(w)},{rootPeerId:${JSON.stringify(owner.peerId)}})`);
  const resolveDurable=(t,name)=>evaluate(t.sessionId,`durableNames.resolve(${JSON.stringify(name)})`);
  await Promise.all([seeDurable(V3,nameA,root),seeDurable(V4,nameB,replacement)]);
  assert.deepEqual(await resolveDurable(V4,"shared"),{status:"ambiguous",roots:[root.peerId,replacement.peerId].sort()});
  await Promise.all([seeDurable(V3,renamed,root),seeDurable(V4,released,replacement)]);
  assert.deepEqual(await resolveDurable(V3,"shared"),{status:"not-found",roots:[]});
  await Promise.all([V3,V4].map(t=>evaluate(t.sessionId,"durableNames.close();true")));
  await Promise.all([V3,V4].map(t=>cmd("Target.closeTarget",{targetId:t.targetId})));
  const V5=await tab(url,contexts[2].browserContextId);await openNames(V5,false);
  assert.deepEqual(await resolveDurable(V5,"genesis"),{status:"single-candidate",roots:[root.peerId]});
  assert.equal((await resolveDurable(V5,"shared")).status,"not-found");
  for(const [wire,owner] of [[nameA,root],[nameB,replacement]])await assert.rejects(seeDurable(V5,wire,owner),/Stale name sequence/);
  await assert.rejects(openNames(N,false),/not provisioned|missing name history/i);
  await evaluate(V5.sessionId,"durableNames.close();true");
  console.log(JSON.stringify({case:"P1-09f-persistent-name-history",browser:info.Browser,physicalHosts:1,realIndexedDB:true,sameOriginTabs:2,concurrentDistinctRoots:true,collisionAmbiguous:true,renameAndWithdrawalPersisted:true,closedBothTabsAndReopened:true,staleReplayRejected:true,independentContextDenied:true,verifierScopePinOnly:true,globalUniqueness:false}));
  // P1-09g.1: actual signed WebRTC root-to-verifier publication (no forwarding).
  await init(V5);
  const directVerifier=await evaluate(V5.sessionId,"lab.identity.peerId");
  for(const t of [V5,R,N])await evaluate(t.sessionId,`(async()=>{const {DiscoveryNode}=await import('/src/discovery/node.mjs');const {DirectNameDiscovery}=await import('/src/discovery/name-discovery.mjs');const {openPersistentNameTable}=await import('/src/identity/names.mjs');const {PeerLab}=await import('/src/transport/session.mjs');lab.directNode=new DiscoveryNode(lab.identity,{restrictedAdmission:true,allowAdmission:p=>lab.directPins.has(p.peerId),restrictedDisclosure:true,allowDisclosure:p=>p.kind==="name"});lab.directPins=new Set();lab.directTable=await openPersistentNameTable({networkId:${JSON.stringify(nameNetwork)},verifierPeerId:lab.identity.peerId,provision:true,allow:()=>true,clock:()=>${now}});lab.directNames=new DirectNameDiscovery(lab.directNode,${JSON.stringify(nameNetwork)},{table:lab.directTable,allowSend:()=>true,allowReceive:()=>true,clock:()=>${now}});lab.DirectPeer=PeerLab;lab.directPeers={};return true})()`);
  for(const [label,t,owner] of [["root",R,root],["replacement",N,replacement]]){
    await evaluate(t.sessionId,`(async()=>{lab.directPins.add(${JSON.stringify(directVerifier)});lab.directPeers.peer=new lab.DirectPeer(lab.identity,${JSON.stringify(directVerifier)});return true})()`);
    await evaluate(V5.sessionId,`(async()=>{lab.directPins.add(${JSON.stringify(owner.peerId)});lab.directPeers[${JSON.stringify(label)}]=new lab.DirectPeer(lab.identity,${JSON.stringify(owner.peerId)});return true})()`);
    const offer=await evaluate(t.sessionId,"lab.directPeers.peer.offer()");
    const answer=await evaluate(V5.sessionId,`lab.directPeers[${JSON.stringify(label)}].answer(${JSON.stringify(offer)})`);
    await evaluate(t.sessionId,`lab.directPeers.peer.accept(${JSON.stringify(answer)}).then(()=>true)`);
    await until(()=>evaluate(t.sessionId,"lab.directPeers.peer.state==='ready'"),"name publisher ready");
    await until(()=>evaluate(V5.sessionId,`lab.directPeers[${JSON.stringify(label)}].state==='ready'`),"name verifier ready");
    await evaluate(t.sessionId,`lab.directNode.attach(${JSON.stringify(directVerifier)},lab.directPeers.peer.protocol);true`);
    await evaluate(V5.sessionId,`lab.directNode.attach(${JSON.stringify(owner.peerId)},lab.directPeers[${JSON.stringify(label)}].protocol);true`);
  }
  const publishDirect=(t,wire)=>evaluate(t.sessionId,`lab.directNames.publish(${JSON.stringify(directVerifier)},${JSON.stringify(wire)}).then(()=>true)`);
  const resolveDirect=name=>evaluate(V5.sessionId,`lab.directTable.resolve(${JSON.stringify(name)})`);
  await publishDirect(R,nameA);await until(async()=> (await resolveDirect("shared")).status==="single-candidate","direct first name");
  await publishDirect(N,nameB);await until(async()=> (await resolveDirect("shared")).status==="ambiguous","direct collision");
  await publishDirect(R,renamed);await until(async()=> (await resolveDirect("genesis")).status==="single-candidate","direct rename");
  // P1-09g.2a: N and R have no direct link. V5 serves only explicitly approved root pins.
  for(const t of [V5,R,N])await evaluate(t.sessionId,`(async()=>{const {PinnedNameLookup}=await import('/src/discovery/name-lookup.mjs');lab.lookupServe=true;lab.lookup=new PinnedNameLookup(lab.directNode,${JSON.stringify(nameNetwork)},{table:lab.directTable,allowQuery:p=>p.peerId===${JSON.stringify(directVerifier)}&&[${JSON.stringify(root.peerId)},${JSON.stringify(replacement.peerId)}].includes(p.rootPeerId),allowServe:p=>lab.lookupServe&&[${JSON.stringify(root.peerId)},${JSON.stringify(replacement.peerId)}].includes(p.rootPeerId),clock:()=>${now}});return true})()`);
  const lookupName=(t,owner)=>evaluate(t.sessionId,`lab.lookup.query(${JSON.stringify(directVerifier)},${JSON.stringify(owner.peerId)})`);
  assert.equal((await lookupName(N,root)).status,"observed");
  assert.deepEqual(await evaluate(N.sessionId,"lab.directTable.resolve('genesis')"),{status:"single-candidate",roots:[root.peerId]});
  assert.equal((await lookupName(R,replacement)).status,"observed");
  assert.equal((await evaluate(R.sessionId,"lab.directTable.resolve('shared')")).status,"single-candidate");
  await publishDirect(N,released);await until(async()=> (await resolveDirect("shared")).status==="not-found","direct withdrawal");
  assert.equal((await lookupName(R,replacement)).status,"withdrawn");
  assert.equal((await evaluate(R.sessionId,"lab.directTable.resolve('shared')")).status,"not-found");
  await evaluate(V5.sessionId,"lab.lookupServe=false;true");
  assert.equal((await lookupName(N,root)).status,"unavailable");
  assert.equal(await evaluate(N.sessionId,`lab.directNode.links.has(${JSON.stringify(root.peerId)})`),false);
  console.log(JSON.stringify({case:"P1-09g.2a-pinned-name-lookup",browser:info.Browser,physicalHosts:1,realWebRTC:true,realIndexedDB:true,oneHop:true,noDirectRootLink:true,pinnedRecordObserved:true,withdrawalObserved:true,disclosureDenied:true,globalLookup:false}));
  await assert.rejects(publishDirect(R,nameB),/Unexpected name network or root/);
  await publishDirect(R,nameA);await until(()=>evaluate(V5.sessionId,"lab.directPeers.root.closed"),"direct stale replay closed");
  assert.deepEqual(await resolveDirect("genesis"),{status:"single-candidate",roots:[root.peerId]});
  for(const t of [V5,R,N])await evaluate(t.sessionId,"lab.directNode.close();for(const p of Object.values(lab.directPeers))p.close();lab.directTable.close();true");
  console.log(JSON.stringify({case:"P1-09g.1-direct-name-discovery",browser:info.Browser,physicalHosts:1,realWebRTC:true,realIndexedDB:true,independentlyPinnedRoots:true,directPublication:true,collisionAmbiguous:true,rename:true,withdrawal:true,thirdPartyPublishDenied:true,staleReplayClosed:true,globalUniqueness:false,thirdPartyForwarding:false}));
  // P1-09h.1: root-assisted atomic local replacement; all key operations stay in creating contexts.
  const migrationTime=await evaluate(R.sessionId,"lab.time");
  const migrationCfg={rootPeerId:root.peerId,verifierPeerId:directVerifier,scope:"device-auth",oldDevicePeerId:device.peerId,replacementPeerId:replacement.peerId};
  for(const t of [D,N,V5])await evaluate(t.sessionId,`(()=>{lab.time=${migrationTime};lab.migrationOpts={... ${JSON.stringify(migrationCfg)},clock:()=>lab.time,allow:lab.allow};return true})()`);
  const oldMigrationCert=await issue(device,1),newMigrationCert=await issue(replacement,1);
  const migrationWithdrawal=await evaluate(R.sessionId,`lab.issueDeviceWithdrawal(lab.identity,{devicePeerId:${JSON.stringify(device.peerId)},scope:"device-auth",seq:2,allow:lab.allow,clock:()=>lab.time})`);
  await evaluate(V5.sessionId,`(async()=>{lab.migrationLedger=await lab.openPersistentDeviceLedger({...lab.migrationOpts,provision:true});await lab.migrationLedger.observeAuthorization(${JSON.stringify(oldMigrationCert)},lab.migrationOpts);return true})()`);
  const migrationChallenge=await evaluate(V5.sessionId,`(async()=>{lab.oldMigrationPending=await lab.prepareDeviceVerifier(${JSON.stringify(oldMigrationCert)},{...lab.migrationOpts,ledger:lab.migrationLedger});return lab.oldMigrationPending.challenge})()`);
  const migrationProof=await evaluate(D.sessionId,`lab.proveDeviceAuthorization(lab.identity,${JSON.stringify(oldMigrationCert)},${JSON.stringify(migrationChallenge)},lab.migrationOpts)`);
  const badMigration=JSON.parse(newMigrationCert);badMigration.body.seq=9;
  await assert.rejects(evaluate(V5.sessionId,`lab.migrationLedger.observeReplacement(${JSON.stringify(migrationWithdrawal)},${JSON.stringify(JSON.stringify(badMigration))},lab.migrationOpts)`),/signature/);
  assert.equal((await evaluate(V5.sessionId,`lab.migrationLedger.assertCurrent(${JSON.stringify(oldMigrationCert)},lab.migrationOpts)`)).body.device,device.peerId);
  const migrated=await evaluate(V5.sessionId,`lab.migrationLedger.observeReplacement(${JSON.stringify(migrationWithdrawal)},${JSON.stringify(newMigrationCert)},lab.migrationOpts)`);
  assert.equal(migrated.root,root.peerId);assert.equal(migrated.replacementDevice,replacement.peerId);
  await assert.rejects(evaluate(V5.sessionId,`lab.oldMigrationPending.verify(${JSON.stringify(migrationProof)})`),/Stale/);
  await evaluate(V5.sessionId,"lab.migrationLedger.close();true");
  await cmd("Target.closeTarget",{targetId:V5.targetId});
  const V6=await tab(url,contexts[2].browserContextId);
  // New tab uses independently retained verifier scope pin, not verifier private key migration.
  await init(V6);
  await evaluate(V6.sessionId,`(async()=>{lab.time=${migrationTime};lab.migrationOpts={...${JSON.stringify(migrationCfg)},clock:()=>lab.time,allow:lab.allow};lab.migrationLedger=await lab.openPersistentDeviceLedger({...lab.migrationOpts,provision:false});return true})()`);
  await assert.rejects(evaluate(V6.sessionId,`lab.migrationLedger.observeAuthorization(${JSON.stringify(oldMigrationCert)},lab.migrationOpts)`),/Stale/);
  const newMigrationChallenge=await evaluate(V6.sessionId,`(async()=>{lab.newMigrationPending=await lab.prepareDeviceVerifier(${JSON.stringify(newMigrationCert)},{...lab.migrationOpts,ledger:lab.migrationLedger});return lab.newMigrationPending.challenge})()`);
  await assert.rejects(evaluate(D.sessionId,`lab.proveDeviceAuthorization(lab.identity,${JSON.stringify(newMigrationCert)},${JSON.stringify(newMigrationChallenge)},lab.migrationOpts)`),/Wrong device/);
  const newMigrationProof=await evaluate(N.sessionId,`lab.proveDeviceAuthorization(lab.identity,${JSON.stringify(newMigrationCert)},${JSON.stringify(newMigrationChallenge)},lab.migrationOpts)`);
  const acceptedMigration=await evaluate(V6.sessionId,`lab.newMigrationPending.verify(${JSON.stringify(newMigrationProof)})`);
  assert.equal(acceptedMigration.root,root.peerId);assert.equal(acceptedMigration.device,replacement.peerId);
  assert.deepEqual(await evaluate(V6.sessionId,`lab.migrationLedger.observeReplacement(${JSON.stringify(migrationWithdrawal)},${JSON.stringify(newMigrationCert)},lab.migrationOpts)`),migrated);
  await evaluate(V6.sessionId,"lab.migrationLedger.close();true");
  console.log(JSON.stringify({case:"P1-09h.1-atomic-device-replacement",browser:info.Browser,physicalHosts:1,realIndexedDB:true,independentRootAndDevices:true,invalidPairPreservedOld:true,oldPendingProofRejected:true,reopenedLedger:true,oldReplayRejected:true,replacementPossessionProven:true,rootUnchanged:true,idempotentRetry:true,publicWireOnly:true,verifierScopePinOnlyAfterReopen:true,actualDeviceLoss:false,globalRevocation:false,rootLossRecovery:false}));
  for(const c of contexts)await cmd("Target.disposeBrowserContext",{browserContextId:c.browserContextId});
  console.log(JSON.stringify({case:"P1-09b-device-delegation",browser:info.Browser,physicalHosts:1,independentContexts:4,distinctKeys:true,privateKeysNonextractable:true,rootPinned:true,validProof:true,replayRejected:true,wrongRootRejected:true,wrongChallengeRejected:true,invalidAttemptConsumed:true,expiredChallengeRejected:true,replacementSameRoot:true,oldDeviceCannotProveReplacement:true,oldCertificateStillValid:true,consentDenied:true,publicWireOnly:true,actualDeviceMigration:false}));
}catch(e){console.error(e.message);process.exitCode=1}
finally{
 ws?.close();for(const p of pending.values())clearTimeout(p.timer);
 chrome?.kill();if(chrome&&chrome.exitCode===null)await Promise.race([once(chrome,"exit").catch(()=>{}),pause(2000)]);
 if(server.listening){server.closeAllConnections();await new Promise(r=>server.close(r));}await rm(profile,{recursive:true,force:true,maxRetries:3,retryDelay:200}).catch(()=>{});
}
