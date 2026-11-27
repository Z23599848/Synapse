// SR-03: signed route discovered via an authenticated third browser, independently approved HTTPS provider.
import assert from "node:assert/strict";
import {spawn,execFileSync} from "node:child_process";
import {X509Certificate,createHash} from "node:crypto";
import {issueCapability,capabilityReplay} from "../../src/discovery/capabilities.mjs";
import {mkdtemp,readFile,rm,access} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {createServer} from "node:http";
import {once} from "node:events";
import {performance} from "node:perf_hooks";
import {createIdentity} from "../../src/identity/identity.mjs";
import {createRelease,verifyRelease} from "../../src/distribution/release.mjs";
import {createMailbox} from "../support/rendezvous-mailbox.mjs";

const root=resolve(import.meta.dirname,"../..");
const routes=new Set(["/lab/webrtc/index.html","/lab/webrtc/style.css","/lab/webrtc/app.mjs","/src/identity/identity.mjs","/src/transport/session.mjs","/src/transport/benchmark.mjs","/src/discovery/contacts.mjs","/src/discovery/node.mjs","/src/discovery/introductions.mjs","/src/dna/manifest.mjs","/src/dna/replica.mjs","/src/dna/storage.mjs","/src/discovery/returning.mjs","/src/discovery/rendezvous.mjs","/src/discovery/routes.mjs","/src/discovery/capabilities.mjs","/src/discovery/capability-client.mjs","/src/discovery/provider-trust.mjs","/src/discovery/route-discovery.mjs"]);
const mime={html:"text/html; charset=utf-8",css:"text/css; charset=utf-8",mjs:"text/javascript; charset=utf-8"};
// A test-only CSP permits a separate loopback mailbox, never arbitrary remote origins.
async function artifact(p){const raw=await readFile(join(root,p.slice(1)),"utf8");return p.endsWith("/index.html")?raw.replace("connect-src 'self'","connect-src 'self' http://127.0.0.1:* https://127.0.0.1:*"):raw}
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
let chrome,ws,tls,spkiPin;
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
const failover=false;
let selectedRoutes=0;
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
async function init(s){
 return evaluate(s,`(async()=>{const {createIdentity}=await import('/src/identity/identity.mjs');const {PeerLab}=await import('/src/transport/session.mjs');const {DiscoveryNode}=await import('/src/discovery/node.mjs');const {DNAReplica}=await import('/src/dna/replica.mjs');const {signContact}=await import('/src/discovery/contacts.mjs');const {createPersistentDNA}=await import('/src/dna/manifest.mjs');const {exportRecovery}=await import('/src/discovery/returning.mjs');const {offerViaMailbox,answerViaMailbox,selectMailbox}=await import("/src/discovery/rendezvous.mjs");globalThis.r2={identity:await createIdentity(),PeerLab,DiscoveryNode,DNAReplica,signContact,createPersistentDNA,exportRecovery,offerViaMailbox,answerViaMailbox,selectMailbox};return r2.identity.peerId})()`);
}
async function attach(s,id,serve){
 return evaluate(s,`(()=>{const m=r2;m.node=new m.DiscoveryNode(m.identity);m.node.attach(${JSON.stringify(id)},m.peer.protocol);m.replica=new m.DNAReplica(m.node,{serve:${serve}});return true})()`);
}
try{
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const url="http://127.0.0.1:"+server.address().port+"/lab/webrtc/";
  const keyPath=join(profile,"r9-key.pem"),certPath=join(profile,"r9-cert.pem");
  execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-keyout",keyPath,"-out",certPath,"-days","1","-subj","/CN=127.0.0.1","-addext","subjectAltName=IP:127.0.0.1"],{stdio:"ignore"});
  tls={key:await readFile(keyPath),cert:await readFile(certPath)};
  spkiPin=createHash("sha256").update(new X509Certificate(tls.cert).publicKey.export({type:"spki",format:"der"})).digest("base64");
  chrome=spawn(exe,["--headless=new","--ignore-certificate-errors-spki-list="+spkiPin,"--no-sandbox","--disable-dev-shm-usage","--no-first-run","--no-default-browser-check","--disable-background-networking","--remote-debugging-port=0","--user-data-dir="+profile,"about:blank"],{stdio:"ignore"});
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
  await evaluate(b,"Promise.all([import('/src/discovery/routes.mjs'),import('/src/discovery/capability-client.mjs'),import('/src/discovery/capabilities.mjs'),import('/src/discovery/route-discovery.mjs'),import('/src/discovery/provider-trust.mjs')]).then(()=>true)");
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
  const newId=await evaluate(c,`(async()=>{const {prepareManualReturn}=await import('/src/discovery/returning.mjs');const {DiscoveryNode}=await import('/src/discovery/node.mjs');const {DNAReplica}=await import('/src/dna/replica.mjs');const x=await prepareManualReturn(${JSON.stringify(recovery)},${JSON.stringify(trust)},{allow:()=>true,isRevoked:()=>false});const {offerViaMailbox,answerViaMailbox,selectMailbox}=await import("/src/discovery/rendezvous.mjs");globalThis.r2={...x,DiscoveryNode,DNAReplica,offerViaMailbox,answerViaMailbox,selectMailbox};return x.identity.peerId})()`);
  assert.notEqual(newId,oldId);assert.notEqual(newId,bootstrapId);
  const noBootstrap=await evaluate(c,`(()=>{const n=new r2.DiscoveryNode(r2.identity);try{n.query(${JSON.stringify(bootstrapId)});return false}catch(e){return /bootstrap/.test(e.message)}finally{n.close()}})()`);
  assert.equal(noBootstrap,true);
  // The returning browser has no direct link to B; provision an independent authenticated bridge D.
  const D=await tab(alt+"/lab/webrtc/",browserContextId),d=D.sessionId;
  const bridgeId=await init(d);
  assert.notEqual(bridgeId,newId);assert.notEqual(bridgeId,bootstrapId);
  await evaluate(b,`(()=>{r2.peer=new r2.PeerLab(r2.identity,${JSON.stringify(bridgeId)});return true})()`);
  await evaluate(d,`(()=>{r2.peer=new r2.PeerLab(r2.identity,${JSON.stringify(bootstrapId)});return true})()`);
  await connect(b,d,[new URL(url).origin,alt]);
  await attach(b,bridgeId,false);await attach(d,bootstrapId,false);
  await evaluate(b,"(()=>{r2.bridge=r2.peer;return true})()");
  await evaluate(d,`(()=>{r2.firstPeer=r2.peer;r2.peer=new r2.PeerLab(r2.identity,${JSON.stringify(newId)});return true})()`);
  await evaluate(c,`(async()=>{const {PeerLab}=await import('/src/transport/session.mjs');r2.direct=r2.peer;r2.peer=new PeerLab(r2.identity,${JSON.stringify(bridgeId)});return true})()`);
  await connect(c,d,[alt]);await attach(c,bridgeId,false);
  await evaluate(d,`(()=>{r2.node.attach(${JSON.stringify(newId)},r2.peer.protocol);return true})()`);
  await evaluate(c,"(()=>{r2.bridge=r2.peer;r2.peer=r2.direct;return true})()");
  await evaluate(b,`(()=>{r2.peer=new r2.PeerLab(r2.identity,${JSON.stringify(newId)});return true})()`);
  for(const session of [b,c,d])await evaluate(session,`(async()=>{const {RouteDiscovery}=await import('/src/discovery/route-discovery.mjs');r2.routes=new RouteDiscovery(r2.node,${JSON.stringify(pin.networkId)});return true})()`);
  const provider=await createIdentity(),issuerReplay=capabilityReplay();
  let routeWire,mailboxURL,issued=0,denied=0;
  const m=await createMailbox({origins:[new URL(url).origin,alt],tls,roleAllowed:role=>['offer','answer'].includes(role),acquire:async(x,token)=>{
   try{
    assert.equal(x.route,routeWire);
    const grant=await issueCapability(provider,x.request,x.route,{replay:issuerReplay,mint:()=>token,allow:p=>p.networkId===pin.networkId&&p.endpoint===mailboxURL&&((p.role==='offer'&&p.requester===newId&&p.target===bootstrapId)||(p.role==='answer'&&p.requester===bootstrapId&&p.target===newId))});
    issued++;return grant;
   }catch(e){denied++;throw e}
  }});
  const decoy=await createMailbox({origins:[new URL(url).origin,alt],tls,roleAllowed:()=>true,acquire:()=>{throw Error("Unapproved provider must not be contacted")}});
  let rtt;
  try{
   mailboxURL=m.offer.url;
   // B advertises its own signed record to D; C obtains it only via authenticated route query.
   routeWire=await evaluate(b,`(async()=>{r2.route=await r2.routes.advertise(${JSON.stringify([decoy.offer.url,mailboxURL])},{allow:()=>true});return r2.route})()`);
   await until(()=>evaluate(d,`!!r2.routes.cache.get(${JSON.stringify(bootstrapId)})`),"bridge receives signed route");
   const hints=await evaluate(c,`(async()=>{const hints=await r2.routes.query(${JSON.stringify(bridgeId)});r2.route=r2.routes.cache.get(${JSON.stringify(bootstrapId)})?.wire;return hints})()`);
   assert.deepEqual(hints,[{peerId:bootstrapId,endpoints:[decoy.offer.url,mailboxURL],trusted:false}]);
   assert.equal(await evaluate(c,"!!r2.route"),true);
   // Independent policy pins supplied by harness; no bearer token or route record supplied to C.
   const opts={networkId:pin.networkId,target:bootstrapId,role:"offer",endpoint:mailboxURL,issuer:provider.peerId,providerURL:new URL('/capability',mailboxURL).href};
   const answerOpts={...opts,target:newId,role:"answer"};
   const negative=await evaluate(c,`(async()=>{const {acquireCapability}=await import('/src/discovery/capability-client.mjs');const {capabilityReplay}=await import('/src/discovery/capabilities.mjs');const {createIdentity}=await import('/src/identity/identity.mjs');const opts=${JSON.stringify(opts)},route=r2.route;let local=false,remote=false;try{await acquireCapability(r2.identity,route,{...opts,replay:capabilityReplay(),allow:()=>false})}catch(e){local=/denied/.test(e.message)}try{await acquireCapability(await createIdentity(),route,{...opts,replay:capabilityReplay(),allow:()=>true})}catch(e){remote=/403/.test(e.message)}return {local,remote}})()`);
   assert.deepEqual(negative,{local:true,remote:true});
   assert.equal(issued,0);assert.equal(denied,1);
   // Resolve locally from the discovered record; policy is independent of gossip.
   const acquire=async(session,config)=>evaluate(session,`(async()=>{const {acquireFromApprovedRoute}=await import('/src/discovery/provider-trust.mjs');const {capabilityReplay}=await import('/src/discovery/capabilities.mjs');const opts=${JSON.stringify(config)},owner=${JSON.stringify(bootstrapId)};const approve=p=>p.requester===r2.identity.peerId&&p.target===opts.target&&p.owner===owner&&p.endpoint===opts.endpoint&&p.networkId===opts.networkId&&p.role===opts.role?opts.issuer:null;r2.acquired=await acquireFromApprovedRoute(r2.identity,r2.route,{networkId:opts.networkId,target:opts.target,role:opts.role,approve,replay:capabilityReplay()});return true})()`);
   const blocked=await evaluate(c,`(async()=>{const {acquireFromApprovedRoute}=await import('/src/discovery/provider-trust.mjs');const {capabilityReplay}=await import('/src/discovery/capabilities.mjs');try{await acquireFromApprovedRoute(r2.identity,r2.route,{networkId:${JSON.stringify(pin.networkId)},target:${JSON.stringify(bootstrapId)},approve:()=>null,replay:capabilityReplay()});return false}catch(e){return /No independently approved/.test(e.message)}})()`);
   assert.equal(blocked,true);
   await acquire(c,opts);await acquire(b,answerOpts);
   assert.equal(decoy.stats().requests,0);
   const connected=await Promise.all([
    evaluate(c,"r2.offerViaMailbox(r2.peer,r2.acquired,{allow:()=>true}).then(()=>{delete r2.acquired;return true})"),
    evaluate(b,"r2.answerViaMailbox(r2.peer,r2.acquired,{allow:()=>true}).then(()=>{delete r2.acquired;return true})")
   ]);
   assert.deepEqual(connected,[true,true]);assert.equal(issued,2);assert.equal(m.stats().grants,2);
   const stats=m.stats();assert.ok(stats.offerSent&&stats.offerTaken&&stats.answerSent&&stats.answerTaken);
  }finally{await m.close();await decoy.close()}
  // Remove the discovery bridge before measuring the direct connection.
  for(const session of [b,c])await evaluate(session,"(()=>{r2.node.close();r2.bridge.close();return true})()");
  await cmd("Target.closeTarget",{targetId:D.targetId});
  rtt=await evaluate(c,"r2.peer.ping()");assert.ok(Number.isFinite(rtt)&&rtt>=0);
  await attach(c,bootstrapId,false);await attach(b,newId,true);
  await evaluate(b,"r2.replica.install(r2.bundle,r2.pin)");
  assert.equal(await evaluate(c,`r2.replica.replicate(${JSON.stringify(bootstrapId)},${JSON.stringify(pin)})`),pin.networkId);
  assert.equal(await evaluate(c,"r2.replica.bundle.chunks.size"),2);
  await assert.rejects(fetch(url,{cache:"no-store",signal:AbortSignal.timeout(5000)}));
  if(failover)assert.equal(selectedRoutes,2);
  console.log(JSON.stringify({case:"SR03-discovered-approved-provider",routeDiscoveredViaBridge:true,bridgeClosedBeforePing:true,unapprovedProviderRequests:0,independentProviderPolicy:true,tlsFixturePinned:true,offerGrantFetched:true,answerGrantFetched:true,answerRolePreprovisioned:false,publicRouteProvidedByHarness:false,unauthorizedRequesterRejected:true,localDenial:true,physicalHosts:1,browser:info.Browser,originalTabClosed:true,primaryStopped:true,alternateVerified:true,files:files.size,freshBrowserContext:true,newIdentity:true,manualSignaling:false,preprovisionedMailbox:true,returningTokensPreprovisioned:false,mailboxStoppedBeforePing:true,authenticated:true,verifiedChunks:2,rttMs:rtt,negative:negatives,noBootstrapRejected:noBootstrap,manifestId:pack.manifestId}));
  await cmd("Target.disposeBrowserContext",{browserContextId});
}catch(e){console.error(e.message);process.exitCode=1}
finally{
 ws?.close();for(const p of pending.values())clearTimeout(p.timer);
 chrome?.kill();if(chrome&&chrome.exitCode===null)await Promise.race([once(chrome,"exit").catch(()=>{}),pause(2000)]);
 await stop(server);await stop(alternate);await rm(profile,{recursive:true,force:true,maxRetries:3,retryDelay:200}).catch(()=>{});
}
