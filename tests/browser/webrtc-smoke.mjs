// C1: actual Chromium, two tabs, same host; no external dependencies.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtemp,readFile,rm,access} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {createServer} from "node:http";
import {once} from "node:events";
import {performance} from "node:perf_hooks";

const root=resolve(import.meta.dirname,"../..");
const routes=new Set(["/lab/webrtc/index.html","/lab/webrtc/style.css","/lab/webrtc/app.mjs","/src/identity/identity.mjs","/src/transport/session.mjs","/src/transport/benchmark.mjs","/src/discovery/contacts.mjs","/src/discovery/node.mjs","/src/discovery/introductions.mjs","/src/dna/manifest.mjs","/src/dna/replica.mjs","/src/discovery/routes.mjs","/src/discovery/route-discovery.mjs"]);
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
  const A=await tab(url),B=await tab(url),a=A.sessionId,b=B.sessionId;
  for(const s of [a,b])assert.equal(await evaluate(s,"isSecureContext && !!crypto.subtle && typeof RTCPeerConnection==='function'"),true);
  const offer=await setupPair(a,b);
  await set(b,"incoming",offer);await click(b,"answer");
  const answer=await until(()=>read(b,"outgoing","value"),"signed answer",40000);
  await set(a,"incoming",answer);await click(a,"accept");
  try {
    await until(async()=>await read(a,"status")==="ready"&&await read(b,"status")==="ready","both authenticated channels ready",40000);
  } catch(e) {
    // Only UI state, never SDP, fingerprints or credentials.
    const states=await Promise.allSettled([read(a,"status"),read(b,"status")]);
    const traces=await Promise.allSettled([a,b].map(s=>evaluate(s,"import('/lab/webrtc/app.mjs').then(m=>m.transportDiagnostics())")));
    console.error(JSON.stringify({case:"C1",phase:"handshake",peerStates:states.map(s=>s.status==="fulfilled"?String(s.value).slice(0,160):"unavailable"),traces:traces.map(s=>s.status==="fulfilled"?s.value:null)}));
    throw e;
  }
  await cmd("Target.activateTarget",{targetId:A.targetId});
  await until(()=>evaluate(a,"!document.hidden && !document.getElementById('ping').disabled"),"A visible ping");
  await click(a,"ping");
  await until(async()=>/^Sample 1:/.test(await read(a,"result")),"real ping/pong");
  await click(a,"stats");
  const result=await until(async()=>{try{return JSON.parse(await read(a,"result"))}catch{return false}},"redacted stats");
  assert.equal(result.samples.length,1);assert.ok(Number.isFinite(result.samples[0])&&result.samples[0]>=0);
  await click(a,"benchmark");
  const batch=await until(async()=>{try{const v=JSON.parse(await read(a,"result"));return v.summary?.count===100?v:false}catch{return false}},"100 measured pings",60000);
  assert.equal(batch.samples.length,100);assert.ok(batch.summary.p95Ms>=batch.summary.minMs);assert.equal(batch.mode,"host");
  console.log(JSON.stringify({case:"C1-benchmark",physicalHosts:1,sampleCount:100,summary:batch.summary,setupElapsedMs:batch.setupElapsedMs,transportBytesSent:batch.transportBytesSent,transportBytesReceived:batch.transportBytesReceived}));
  // Explicitly close and create a fresh session; tampered offer must not open a channel.
  await click(a,"close");await click(b,"close");
  const invalid=JSON.parse(await setupPair(a,b));invalid.body.sdp+="!";
  await set(b,"incoming",JSON.stringify(invalid));await click(b,"answer");
  await until(async()=>/signature/i.test(await read(b,"status")),"tampered signal rejected");
  assert.equal(await read(b,"outgoing","value"),"");
  await click(a,"close");await click(b,"close");
  console.log(JSON.stringify({case:"C1",browser:info.Browser,physicalHosts:1,tabs:2,hostOnly:true,authenticatedChannel:true,tamperRejected:true,stats:result},null,2));
  // C8: use the transport module directly, because the UI is intentionally single-session.
  // Each tab owns one identity and two independent PeerLab connections.
  const C=await tab(url),c=C.sessionId;
  const init=async s=>evaluate(s,`(async()=>{const {createIdentity}=await import('/src/identity/identity.mjs');const {PeerLab}=await import('/src/transport/session.mjs');const identity=await createIdentity();globalThis.meshLab={identity,PeerLab,links:Object.create(null)};return identity.peerId})()`);
  const ids=await Promise.all([a,b,c].map(init));assert.equal(new Set(ids).size,3);
  async function edge(left,right,li,ri){
    const offer=await evaluate(left,`(async()=>{const m=globalThis.meshLab;const id=${JSON.stringify(ri)};m.links[id]=new m.PeerLab(m.identity,id);return m.links[id].offer()})()`);
    const answer=await evaluate(right,`(async()=>{const m=globalThis.meshLab;const id=${JSON.stringify(li)};m.links[id]=new m.PeerLab(m.identity,id);return m.links[id].answer(${JSON.stringify(offer)})})()`);
    await evaluate(left,`globalThis.meshLab.links[${JSON.stringify(ri)}].accept(${JSON.stringify(answer)})`);
    try{
    await until(async()=>await evaluate(left,`globalThis.meshLab.links[${JSON.stringify(ri)}].state==='ready'`)&&await evaluate(right,`globalThis.meshLab.links[${JSON.stringify(li)}].state==='ready'`),"mesh edge ready",40000);
    }catch(e){
      const traces=await Promise.allSettled([evaluate(left,`globalThis.meshLab.links[${JSON.stringify(ri)}].diagnostics()`),evaluate(right,`globalThis.meshLab.links[${JSON.stringify(li)}].diagnostics()`)]);
      console.error(JSON.stringify({case:"mesh-edge-failure",traces:traces.map(s=>s.status==="fulfilled"?s.value:null)}));throw e;
    }
  }
  const ping=async(s,id)=>evaluate(s,`globalThis.meshLab.links[${JSON.stringify(id)}].ping()`);
  await edge(a,b,ids[0],ids[1]);await edge(b,c,ids[1],ids[2]);
  // D1: discover over a sparse topology, before establishing the third edge.
  for(const s of [a,b,c])await evaluate(s,`(async()=>{const {DiscoveryNode}=await import('/src/discovery/node.mjs');const m=globalThis.meshLab;m.discovery=new DiscoveryNode(m.identity);for(const [id,link] of Object.entries(m.links))m.discovery.attach(id,link.protocol);return true})()`);
  // Preload the introduction module on every tab before deliberately stopping the origin.
  for(const s of [a,b,c])await evaluate(s,"Promise.all([import('/src/discovery/introductions.mjs'),import('/src/dna/manifest.mjs'),import('/src/dna/replica.mjs')]).then(()=>true)");
  // R8: each browser holds the same independently supplied synthetic network pin.
  const routeNetwork=await evaluate(b,`(async()=>{const {digest}=await import('/src/identity/identity.mjs');return digest(new TextEncoder().encode('synthetic R8 browser network'))})()`);
  for(const s of [a,b,c])await evaluate(s,`(async()=>{const {RouteDiscovery}=await import('/src/discovery/route-discovery.mjs');const m=globalThis.meshLab;m.routes=new RouteDiscovery(m.discovery,${JSON.stringify(routeNetwork)});return true})()`);
  // GOV-001 G1/G2: shut down the only application HTTP origin after code is loaded.
  // The DevTools harness remains a local test controller, not a signaling service.
  server.closeAllConnections();
  await new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()));
  await assert.rejects(fetch(url,{signal:AbortSignal.timeout(3000),cache:"no-store"}));
  const emptyBootstrap=await evaluate(a,`(async()=>{const {DiscoveryNode}=await import('/src/discovery/node.mjs');const m=globalThis.meshLab;const n=new DiscoveryNode(m.identity);try{n.query(${JSON.stringify(ids[1])});return false}catch(e){return /bootstrap/.test(e.message)}finally{n.close()}})()`);
  assert.equal(emptyBootstrap,true);
  assert.ok(Number.isFinite(await ping(a,ids[1])));
  console.log(JSON.stringify({case:"G1-origin-off",physicalHosts:1,originStopped:true,freshOriginFetchFailed:true,loadedNoBootstrapFailed:true,existingLinkAlive:true}));
  assert.equal(await evaluate(a,`!!globalThis.meshLab.links[${JSON.stringify(ids[2])}]`),false);
  await evaluate(c,"globalThis.meshLab.discovery.advertise(true)");
  await until(()=>evaluate(b,`!!globalThis.meshLab.discovery.cache.get(${JSON.stringify(ids[2])})`),"B learns consented C record");
  const discovered=await evaluate(a,`globalThis.meshLab.discovery.query(${JSON.stringify(ids[1])})`);
  assert.deepEqual(discovered,[ids[2]]);
  // R8: A knows only its authenticated neighbor B; discover C's signed inert hints over WebRTC.
  const routeHints=['https://peer.example/mailbox','https://alternate.example/mailbox'];
  assert.equal(await evaluate(a,`globalThis.meshLab.routes.cache.get(${JSON.stringify(ids[2])})===null`),true);
  await evaluate(c,`globalThis.meshLab.routes.advertise(${JSON.stringify(routeHints)},{allow:()=>true})`);
  await until(()=>evaluate(b,`!!globalThis.meshLab.routes.cache.get(${JSON.stringify(ids[2])})`),'B receives signed route');
  const found=await evaluate(a,`globalThis.meshLab.routes.query(${JSON.stringify(ids[1])})`);
  assert.deepEqual(found,[{peerId:ids[2],endpoints:routeHints,trusted:false}]);
  assert.equal(await evaluate(a,`globalThis.meshLab.discovery.links.has(${JSON.stringify(ids[2])})`),false);
  await evaluate(c,'globalThis.meshLab.routes.advertise([])');
  await until(()=>evaluate(b,`!globalThis.meshLab.routes.cache.get(${JSON.stringify(ids[2])})`),'B processes signed route withdrawal');
  assert.deepEqual(await evaluate(a,`globalThis.meshLab.routes.query(${JSON.stringify(ids[1])})`),[]);
  console.log(JSON.stringify({case:'R8-browser-route-discovery',physicalHosts:1,tabs:3,originStopped:true,authenticatedNeighbor:true,unknownPeerDiscovered:true,publicHints:found[0].endpoints.length,trusted:false,directLinkBeforeDiscovery:false,withdrawalStopsForwarding:true,endpointProbed:false}));
  // D2: approved endpoints exchange signed SDP through B, not through CDP.
  for(const [s,i] of [[a,0],[b,1],[c,2]])await evaluate(s,`(async()=>{const {Introductions}=await import('/src/discovery/introductions.mjs');const m=globalThis.meshLab;const allowed=${JSON.stringify(i===2?ids[0]:null)};m.intro=new Introductions(m.discovery,{allowInbound:(source,via)=>source===allowed&&via===${JSON.stringify(ids[1])}});return true})()`);
  await evaluate(a,`(()=>{const m=globalThis.meshLab;m.introResult="pending";m.intro.connect(${JSON.stringify(ids[1])},${JSON.stringify(ids[2])}).then(peer=>{m.links[${JSON.stringify(ids[2])}]=peer;m.introResult="accepted"},()=>{m.introResult="failed"});return true})()`);
  await until(()=>evaluate(a,`globalThis.meshLab.introResult==="accepted"&&globalThis.meshLab.links[${JSON.stringify(ids[2])}]?.state==="ready"`),"automatic A-C ready",100000);
  await until(()=>evaluate(c,`globalThis.meshLab.intro.direct.get(${JSON.stringify(ids[0])})?.state==="ready"`),"automatic C-A ready",40000);
  await evaluate(c,`globalThis.meshLab.links[${JSON.stringify(ids[0])}]=globalThis.meshLab.intro.direct.get(${JSON.stringify(ids[0])});true`);
  const autoRTT=await ping(a,ids[2]);assert.ok(Number.isFinite(autoRTT)&&autoRTT>=0);
  console.log(JSON.stringify({case:"D2",physicalHosts:1,tabs:3,initialEdges:2,automaticDirectConnection:true,endpointPinsApproved:true,manualSDPAfterBootstrap:false,directRTTms:autoRTT,originStopped:true}));
  await evaluate(c,"globalThis.meshLab.discovery.advertise(false)");
  await until(()=>evaluate(b,`!globalThis.meshLab.discovery.cache.get(${JSON.stringify(ids[2])})`),"B processes withdrawal");
  assert.deepEqual(await evaluate(a,`globalThis.meshLab.discovery.query(${JSON.stringify(ids[1])})`),[]);
  // G3: B is Genesis, A is Eve; only the trusted public pin crosses CDP.
  const dnaPin=await evaluate(b,`(async()=>{const {createDNA}=await import('/src/dna/manifest.mjs');const {DNAReplica}=await import('/src/dna/replica.mjs');const m=globalThis.meshLab;const bundle=await createDNA(m.identity,[new TextEncoder().encode("synapse synthetic genesis"),new Uint8Array(768).fill(17)]);m.dna=new DNAReplica(m.discovery,{serve:true});const pin={genesis:m.identity.peerId,networkId:bundle.networkId};await m.dna.install(bundle,pin);return pin})()`);
  await evaluate(a,`(async()=>{const {DNAReplica}=await import('/src/dna/replica.mjs');const m=globalThis.meshLab;m.dna=new DNAReplica(m.discovery,{serve:true});m.dnaResult="pending";m.dna.replicate(${JSON.stringify(ids[1])},${JSON.stringify(dnaPin)}).then(()=>m.dnaResult="ready",()=>m.dnaResult="failed");return true})()`);
  await until(()=>evaluate(a,"globalThis.meshLab.dnaResult==='ready'"),"Eve verified full DNA",20000);
  assert.equal(await evaluate(a,"globalThis.meshLab.dna.bundle.chunks.size"),2);
  assert.equal(await evaluate(a,"globalThis.meshLab.dna.bundle.pin.networkId"),dnaPin.networkId);
  for(const s of [a,b,c])await evaluate(s,"globalThis.meshLab.discovery.close();true");
  console.log(JSON.stringify({case:"D1-D7-subset",physicalHosts:1,tabs:3,initialEdges:2,discoveredViaNeighbor:true,withdrawalStopsAdvertisement:true,automaticDirectConnection:true}));
  // A-C already established through the introduction protocol above.
  const edges={AB:await ping(a,ids[1]),BC:await ping(b,ids[2]),AC:await ping(a,ids[2])};
  assert.ok(Object.values(edges).every(n=>Number.isFinite(n)&&n>=0));
  await cmd("Target.closeTarget",{targetId:B.targetId});
  // Surviving direct edge is independent; no claim of automatic rerouting.
  const survivingRTT=await ping(a,ids[2]);assert.ok(Number.isFinite(survivingRTT)&&survivingRTT>=0);
  await until(async()=>await evaluate(a,`globalThis.meshLab.links[${JSON.stringify(ids[1])}].closed`)&&await evaluate(c,`globalThis.meshLab.links[${JSON.stringify(ids[1])}].closed`),"closed B links detected",45000);
  // Form a fresh authenticated A-C transport after Genesis has departed.
  await evaluate(a,`globalThis.meshLab.links[${JSON.stringify(ids[2])}].close();true`);
  await evaluate(c,`globalThis.meshLab.links[${JSON.stringify(ids[0])}].close();true`);
  await edge(c,a,ids[2],ids[0]);
  for(const [s,other] of [[a,ids[2]],[c,ids[0]]])await evaluate(s,`(async()=>{const {DiscoveryNode}=await import('/src/discovery/node.mjs');const {DNAReplica}=await import('/src/dna/replica.mjs');const m=globalThis.meshLab;const retained=m.dna?.bundle;m.discovery=new DiscoveryNode(m.identity);m.discovery.attach(${JSON.stringify(other)},m.links[${JSON.stringify(other)}].protocol);m.dna=new DNAReplica(m.discovery,{serve:true});if(retained)await m.dna.install(retained,retained.pin);return true})()`);
  assert.equal(await evaluate(c,"globalThis.meshLab.dna.bundle===null"),true);
  await evaluate(c,`(()=>{const m=globalThis.meshLab;m.dnaResult="pending";m.dna.replicate(${JSON.stringify(ids[0])},${JSON.stringify(dnaPin)}).then(()=>m.dnaResult="ready",()=>m.dnaResult="failed");return true})()`);
  await until(()=>evaluate(c,"globalThis.meshLab.dnaResult==='ready'"),"third peer verified DNA from Eve",20000);
  assert.equal(await evaluate(c,"globalThis.meshLab.dna.bundle.pin.networkId"),dnaPin.networkId);
  assert.equal(await evaluate(c,"globalThis.meshLab.dna.bundle.chunks.size"),2);
  console.log(JSON.stringify({case:"G3-DNA",physicalHosts:1,genesisClosed:true,originStopped:true,eveVerified:true,newTransportAfterGenesisClosed:true,thirdPeerVerified:true,verifiedChunks:2,preloadedClient:true,knownBootstrap:true,durableStorage:false}));
  for(const s of [a,c])await evaluate(s,"globalThis.meshLab.discovery.close();Object.values(globalThis.meshLab.links).forEach(x=>x.close());true");
  console.log(JSON.stringify({case:"C8",browser:info.Browser,physicalHosts:1,tabs:3,hostOnly:true,authenticatedEdges:3,initialRTTms:edges,closedNode:"B",closedLinksDetected:true,survivingACRTTms:survivingRTT,automaticRouting:false},null,2));

}catch(e){console.error(e.message);process.exitCode=1}
finally{
  ws?.close();for(const p of pending.values())clearTimeout(p.timer);
  chrome?.kill();if(chrome&&chrome.exitCode===null)await Promise.race([once(chrome,"exit").catch(()=>{}),pause(2000)]);
  if(server.listening){server.closeAllConnections();await new Promise(r=>server.close(r));}await rm(profile,{recursive:true,force:true,maxRetries:3,retryDelay:200}).catch(()=>{});
}
