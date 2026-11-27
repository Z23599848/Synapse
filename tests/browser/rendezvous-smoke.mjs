// R6: automatic rendezvous after primary origin shutdown; lab loopback only.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtemp,readFile,rm,access} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {createServer} from "node:http";
import {once} from "node:events";
import {performance} from "node:perf_hooks";
import {createIdentity,randomNonce} from "../../src/identity/identity.mjs";
import {createRelease,verifyRelease} from "../../src/distribution/release.mjs";
import {createMailbox} from "../support/rendezvous-mailbox.mjs";

const root=resolve(import.meta.dirname,"../..");
const routes=new Set(["/lab/webrtc/index.html","/lab/webrtc/style.css","/lab/webrtc/app.mjs","/src/identity/identity.mjs","/src/transport/session.mjs","/src/transport/benchmark.mjs","/src/discovery/contacts.mjs","/src/discovery/node.mjs","/src/discovery/introductions.mjs","/src/dna/manifest.mjs","/src/dna/replica.mjs","/src/dna/storage.mjs","/src/discovery/returning.mjs","/src/discovery/rendezvous.mjs"]);
const mime={html:"text/html; charset=utf-8",css:"text/css; charset=utf-8",mjs:"text/javascript; charset=utf-8"};
// A test-only CSP permits a separate loopback mailbox, never arbitrary remote origins.
async function artifact(p){const raw=await readFile(join(root,p.slice(1)),"utf8");return p.endsWith("/index.html")?raw.replace("connect-src 'self'","connect-src 'self' http://127.0.0.1:*"):raw}
const server=createServer(async(req,res)=>{
  const p=req.url==="/lab/webrtc/"?"/lab/webrtc/index.html":req.url;
  if(!routes.has(p)){res.writeHead(404);res.end();return}
  try{const data=await artifact(p);res.writeHead(200,{"Content-Type":mime[p.split(".").pop()],"Cache-Control":"no-store"});res.end(data)}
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
    const id=++serial;const timer=setTimeout(()=>{pending.delete(id);reject(Error("CDP timeout: "+method))},70000);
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
const failover=process.argv.includes('--failover');
let selectedRoutes=0;
const coordinated=process.argv.includes('--coordinated');
const retry=process.argv.includes('--retry');
assert.ok([coordinated,failover,retry].filter(Boolean).length<=1);
let coordinatedResult=null,retryResult=null;
async function connect(a,b,origins){
 const m=await createMailbox({origins});
 try{
  let aConfig=m.offer,bConfig=m.answer;
  if(failover){
   const dead=await createMailbox({origins});await dead.close();
   const select=(session,configs)=>evaluate(session,`r2.selectMailbox(${JSON.stringify(configs)},{allow:()=>true}).then(x=>{r2.selected=x.mailbox;return {index:x.index,attempts:x.attempts}})`);
   const choices=await Promise.all([select(a,[dead.offer,m.offer]),select(b,[dead.answer,m.answer])]);
   for(const choice of choices)assert.deepEqual(choice,{index:1,attempts:[{index:0,status:'unreachable'},{index:1,status:'available'}]});
   selectedRoutes++;
  }
  // Only pre-authorized route capabilities are passed by the harness; SDP never passes through CDP.
  const result=await Promise.all([
   evaluate(a,`r2.offerViaMailbox(r2.peer,${failover?"r2.selected":JSON.stringify(aConfig)},{allow:()=>true}).then(()=>true)`),
   evaluate(b,`r2.answerViaMailbox(r2.peer,${failover?"r2.selected":JSON.stringify(bConfig)},{allow:()=>true}).then(()=>true)`)
  ]);
  assert.deepEqual(result,[true,true]);
  const stats=m.stats();assert.ok(stats.offerSent&&stats.offerTaken&&stats.answerSent&&stats.answerTaken);
 }finally{await m.close()}
 const rtt=await evaluate(a,"r2.peer.ping()");assert.ok(Number.isFinite(rtt)&&rtt>=0);return rtt;
}
async function coordinatedConnect(a,b,origins,plan){
 // Existing independently provisioned authenticated connection is the control path.
 await connect(a,b,origins);
 for(const session of [a,b])await evaluate(session,`(()=>{r2.control=r2.peer;r2.remoteReport=null;r2.control.protocol.setDiscoveryHandler(w=>{if(r2.remoteReport!==null)throw Error("Duplicate report");r2.remoteReport=w});return true})()`);
 const asymmetric=await createMailbox({origins,probeAvailable:role=>role==="offer"}),common=await createMailbox({origins});
 try{
  const prepare=(session,configs)=>evaluate(session,`(async()=>{const {prepareCoordinatedSelection}=await import('/src/discovery/rendezvous.mjs');r2.preflight=await prepareCoordinatedSelection(r2.identity,${JSON.stringify(configs)},{...${JSON.stringify(plan)},allow:()=>true});return JSON.parse(r2.preflight.report).body.available})()`);
  const vectors=await Promise.all([prepare(a,[asymmetric.offer,common.offer]),prepare(b,[asymmetric.answer,common.answer])]);
  assert.deepEqual(vectors,[[true,true],[false,true]]);
  // No report or SDP copied by CDP. Each browser sends its signed report via WebRTC.
  await Promise.all([a,b].map(s=>evaluate(s,"(()=>{r2.control.protocol.sendDiscovery(r2.preflight.report);return true})()")));
  await Promise.all([a,b].map(s=>until(()=>evaluate(s,"typeof r2.remoteReport==='string'"),"signed report via authenticated control link",10000)));
  const selected=await Promise.all([a,b].map(s=>evaluate(s,`(async()=>{const x=await r2.preflight.select(r2.remoteReport);r2.selected=x.mailbox;delete r2.preflight;delete r2.remoteReport;return x.index})()`)));
  assert.deepEqual(selected,[1,1]);
  for(const session of [a,b])await evaluate(session,`(()=>{r2.peer=new r2.PeerLab(r2.identity,r2.control.peerId);return true})()`);
  const connected=await Promise.all([
   evaluate(a,"r2.offerViaMailbox(r2.peer,r2.selected,{allow:()=>true}).then(()=>{delete r2.selected;return true})"),
   evaluate(b,"r2.answerViaMailbox(r2.peer,r2.selected,{allow:()=>true}).then(()=>{delete r2.selected;return true})")
  ]);
  assert.deepEqual(connected,[true,true]);
  const skipped=asymmetric.stats(),used=common.stats();
  assert.equal(skipped.offerSent,false);assert.equal(skipped.answerSent,false);
  assert.equal(skipped.requests,2);assert.ok(used.offerSent&&used.offerTaken&&used.answerSent&&used.answerTaken);
  coordinatedResult={vectors,selected,skippedSDP:false,reportExchange:"authenticated-webrtc",controlPreprovisioned:true};
 }finally{
  await asymmetric.close();await common.close();
  await Promise.all([a,b].map(s=>evaluate(s,"(()=>{r2.control.close();return r2.control.closed})()")));
 }
 const rtt=await evaluate(a,"r2.peer.ping()");assert.ok(Number.isFinite(rtt)&&rtt>=0);return rtt;
}
async function retryConnect(a,b,origins,plan){
 await connect(a,b,origins);
 // Both sides retain an independently established authenticated control channel.
 for(const session of [a,b])await evaluate(session,`(()=>{r2.control=r2.peer;r2.outcomes=new Map();r2.waiters=new Map();r2.attemptPeers=[];r2.control.protocol.setDiscoveryHandler(w=>{const n=JSON.parse(w).body.attempt;if(!Number.isInteger(n)||n<0||n>1||r2.outcomes.has(n))throw Error("Unexpected retry outcome");r2.outcomes.set(n,w);r2.waiters.get(n)?.(w)});return true})()`);
 const failed=await createMailbox({origins,signalStatus:(_role,action,state)=>((action==="take-answer"&&state.offerTaken)||(action==="answer"&&state.offerTaken))?503:204});
 const fresh=await createMailbox({origins});
 try{
  const run=(session,configs)=>evaluate(session,`(async()=>{const {runCoordinatedRetry}=await import('/src/discovery/rendezvous.mjs');const result=await runCoordinatedRetry(r2.identity,${JSON.stringify(configs)},{...${JSON.stringify(plan)},allow:()=>true,createPeer:()=>{const p=new r2.PeerLab(r2.identity,r2.control.peerId);r2.attemptPeers.push(p);return p},exchange:(wire,{attempt,signal})=>{r2.control.protocol.sendDiscovery(wire);if(r2.outcomes.has(attempt))return r2.outcomes.get(attempt);return new Promise((resolve,reject)=>{const abort=()=>{r2.waiters.delete(attempt);reject(Error("Control exchange aborted"))};signal.addEventListener("abort",abort,{once:true});r2.waiters.set(attempt,w=>{signal.removeEventListener("abort",abort);r2.waiters.delete(attempt);resolve(w)})})}});r2.peer=result.peer;return {index:result.index,attempts:result.attempts,firstClosed:r2.attemptPeers[0].closed,secondReady:r2.peer.state==="ready",freshSession:r2.attemptPeers[0].session!==r2.peer.session,session:r2.peer.session,firstSession:r2.attemptPeers[0].session}})()`);
  const results=await Promise.all([run(a,[failed.offer,fresh.offer]),run(b,[failed.answer,fresh.answer])]);
  for(const x of results){assert.equal(x.index,1);assert.equal(x.attempts,2);assert.equal(x.firstClosed,true);assert.equal(x.secondReady,true);assert.equal(x.freshSession,true);assert.ok(x.firstSession)}
  assert.equal(results[0].session,results[1].session);assert.equal(results[0].firstSession,results[1].firstSession);
  const rejected=failed.stats(),used=fresh.stats();
  assert.ok(rejected.offerSent&&rejected.offerTaken&&!rejected.answerSent&&!rejected.answerTaken);
  assert.ok(used.offerSent&&used.offerTaken&&used.answerSent&&used.answerTaken);
  retryResult={attempts:[2,2],selected:[1,1],firstSessionsClosed:true,freshMatchingSession:true,offerConsumedBeforeFailure:true,answerNotSentOnFailedRoute:true,reportExchange:"authenticated-webrtc",controlPreprovisioned:true};
 }finally{
  await failed.close();await fresh.close();
  await Promise.all([a,b].map(s=>evaluate(s,"(()=>{r2.control.close();return r2.control.closed})()")));
 }
 const rtt=await evaluate(a,"r2.peer.ping()");assert.ok(Number.isFinite(rtt)&&rtt>=0);return rtt;
}
async function init(s){
 return evaluate(s,`(async()=>{const {createIdentity}=await import('/src/identity/identity.mjs');const {PeerLab}=await import('/src/transport/session.mjs');const {DiscoveryNode}=await import('/src/discovery/node.mjs');const {DNAReplica}=await import('/src/dna/replica.mjs');const {signContact}=await import('/src/discovery/contacts.mjs');const {createPersistentDNA}=await import('/src/dna/manifest.mjs');const {exportRecovery}=await import('/src/discovery/returning.mjs');const {offerViaMailbox,answerViaMailbox,selectMailbox}=await import("/src/discovery/rendezvous.mjs");globalThis.r2={identity:await createIdentity(),PeerLab,DiscoveryNode,DNAReplica,signContact,createPersistentDNA,exportRecovery,offerViaMailbox,answerViaMailbox,selectMailbox};return r2.identity.peerId})()`);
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
  await connect(a,b,[new URL(url).origin]);await attach(a,bootstrapId,false);await attach(b,oldId,true);
  await evaluate(b,"r2.replica.install(r2.bundle,r2.pin)");
  assert.equal(await evaluate(a,`r2.replica.replicate(${JSON.stringify(bootstrapId)},${JSON.stringify(pin)})`),pin.networkId);
  const contact=await evaluate(b,"r2.signContact(r2.identity,{seq:1,introduce:true})");
  const recovery=await evaluate(a,`r2.exportRecovery(r2.replica.bundle,${JSON.stringify(contact)},${JSON.stringify(trust)},{allow:()=>true,isRevoked:()=>false})`);
  const signer=await createIdentity(),files=new Map();
  for(const p of routes)files.set(p.slice(1),await artifact(p));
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
  const newId=await evaluate(c,`(async()=>{const {prepareManualReturn}=await import('/src/discovery/returning.mjs');const {DiscoveryNode}=await import('/src/discovery/node.mjs');const {DNAReplica}=await import('/src/dna/replica.mjs');const x=await prepareManualReturn(${JSON.stringify(recovery)},${JSON.stringify(trust)},{allow:()=>true,isRevoked:()=>false});const {offerViaMailbox,answerViaMailbox,selectMailbox}=await import("/src/discovery/rendezvous.mjs");const {PeerLab}=await import("/src/transport/session.mjs");globalThis.r2={...x,PeerLab,DiscoveryNode,DNAReplica,offerViaMailbox,answerViaMailbox,selectMailbox};return x.identity.peerId})()`);
  assert.notEqual(newId,oldId);assert.notEqual(newId,bootstrapId);
  const noBootstrap=await evaluate(c,`(()=>{const n=new r2.DiscoveryNode(r2.identity);try{n.query(${JSON.stringify(bootstrapId)});return false}catch(e){return /bootstrap/.test(e.message)}finally{n.close()}})()`);
  assert.equal(noBootstrap,true);
  await evaluate(b,`(()=>{r2.peer=new r2.PeerLab(r2.identity,${JSON.stringify(newId)});return true})()`);
  const plan={networkId:pin.networkId,offerPeer:newId,answerPeer:bootstrapId,round:randomNonce()};
  const rtt=retry?await retryConnect(c,b,[new URL(url).origin,alt],plan):coordinated?await coordinatedConnect(c,b,[new URL(url).origin,alt],plan):await connect(c,b,[new URL(url).origin,alt]);await attach(c,bootstrapId,false);await attach(b,newId,true);
  await evaluate(b,"r2.replica.install(r2.bundle,r2.pin)");
  assert.equal(await evaluate(c,`r2.replica.replicate(${JSON.stringify(bootstrapId)},${JSON.stringify(pin)})`),pin.networkId);
  assert.equal(await evaluate(c,"r2.replica.bundle.chunks.size"),2);
  await assert.rejects(fetch(url,{cache:"no-store",signal:AbortSignal.timeout(5000)}));
  if(failover)assert.equal(selectedRoutes,2);
  console.log(JSON.stringify({case:retry?"SR05b-fresh-attempt-retry":coordinated?"SR05a-coordinated-preflight":failover?"R7-route-failover":"R6-automatic-rendezvous",coordinatedResult,retryResult,controlStoppedBeforePing:coordinated||retry,selectedRoutes,preflightOnly:!retry,physicalHosts:1,browser:info.Browser,originalTabClosed:true,primaryStopped:true,alternateVerified:true,files:files.size,freshBrowserContext:true,newIdentity:true,manualSignaling:false,preprovisionedMailbox:true,mailboxStoppedBeforePing:true,authenticated:true,verifiedChunks:2,rttMs:rtt,negative:negatives,noBootstrapRejected:noBootstrap,manifestId:pack.manifestId}));
  await cmd("Target.disposeBrowserContext",{browserContextId});
}catch(e){console.error(e.message);process.exitCode=1}
finally{
 ws?.close();for(const p of pending.values())clearTimeout(p.timer);
 chrome?.kill();if(chrome&&chrome.exitCode===null)await Promise.race([once(chrome,"exit").catch(()=>{}),pause(2000)]);
 await stop(server);await stop(alternate);await rm(profile,{recursive:true,force:true,maxRetries:3,retryDelay:200}).catch(()=>{});
}
