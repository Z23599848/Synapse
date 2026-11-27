// SR-07d: real Chromium isolated class rate budgets with controlled clock.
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
const routes=new Set(["/lab/webrtc/index.html","/lab/webrtc/style.css","/lab/webrtc/app.mjs","/src/identity/identity.mjs","/src/transport/session.mjs","/src/transport/benchmark.mjs","/src/discovery/contacts.mjs","/src/discovery/node.mjs","/src/discovery/introductions.mjs","/src/dna/manifest.mjs","/src/dna/replica.mjs","/src/dna/storage.mjs","/src/discovery/returning.mjs","/src/discovery/rendezvous.mjs","/src/discovery/routes.mjs","/src/discovery/route-discovery.mjs"]);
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
const failover=false;let selectedRoutes=0;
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

async function init(session,restricted){
 return evaluate(session,`(async()=>{const {createIdentity}=await import('/src/identity/identity.mjs');const {PeerLab,authenticatedPeerBinding}=await import('/src/transport/session.mjs');const {DiscoveryNode}=await import('/src/discovery/node.mjs');const {offerViaMailbox,answerViaMailbox}=await import('/src/discovery/rendezvous.mjs');const identity=await createIdentity();const m=globalThis.r2={identity,PeerLab,authenticatedPeerBinding,offerViaMailbox,answerViaMailbox,peers:[],pins:new Set()};m.node=new DiscoveryNode(identity,{restrictedAdmission:${restricted},allowAdmission:p=>p.local===identity.peerId&&m.pins.has(p.peerId)});return identity.peerId})()`);
}
async function transport(a,b,aid,bid,origin){
 for(const [session,id] of [[a,bid],[b,aid]])await evaluate(session,`(()=>{r2.peer=new r2.PeerLab(r2.identity,${JSON.stringify(id)});r2.peers.push(r2.peer);return true})()`);
 await connect(a,b,[origin]);
}
const attach=(s,id)=>evaluate(s,`(()=>{r2.node.attach(${JSON.stringify(id)},r2.peer.protocol);return true})()`);
const denied=(s,id)=>evaluate(s,`(()=>{try{r2.node.attach(${JSON.stringify(id)},r2.peer.protocol);return false}catch(e){return /admission/.test(e.message)}})()`);
const stats=s=>evaluate(s,"r2.node.resourceStats()");
const query=(s,id)=>evaluate(s,`r2.node.query(${JSON.stringify(id)},1)`);
try{
 server.listen(0,"127.0.0.1");await once(server,"listening");
 const origin="http://127.0.0.1:"+server.address().port,url=origin+"/lab/webrtc/";
 chrome=spawn(exe,["--headless=new","--no-sandbox","--disable-dev-shm-usage","--no-first-run","--no-default-browser-check","--disable-background-networking","--remote-debugging-port=0","--user-data-dir="+profile,"about:blank"],{stdio:"ignore"});
 chrome.on("error",()=>{});
 const port=await until(async()=>{const p=(await readFile(join(profile,"DevToolsActivePort"),"utf8")).split("\n")[0];return /^\d+$/.test(p)?p:false},"DevTools port");
 const info=await (await fetch("http://127.0.0.1:"+port+"/json/version")).json();
 ws=new WebSocket(info.webSocketDebuggerUrl);await once(ws,"open");
 ws.addEventListener("message",e=>{const m=JSON.parse(e.data);const p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)});
 const tabs=await Promise.all([tab(url),tab(url),tab(url)]);
 const [a,b,c]=tabs.map(t=>t.sessionId);
 const [aid,bid,cid]=await Promise.all([init(a,false),init(b,true),init(c,false)]);
 await evaluate(b,`(async()=>{const {DiscoveryNode}=await import('/src/discovery/node.mjs');r2.node.close();r2.pins.add(${JSON.stringify(aid)});r2.pins.add(${JSON.stringify(cid)});r2.time=1000;r2.node=new DiscoveryNode(r2.identity,{restrictedAdmission:true,allowAdmission:p=>r2.pins.has(p.peerId),rate:{clock:()=>r2.time,peerBurst:2,peerPerSecond:2,sharedBurst:1,sharedPerSecond:1,reservedBurst:1,reservedPerSecond:1,reservedPeers:[${JSON.stringify(cid)}]}});return true})()`);
 await transport(a,b,aid,bid,origin);await attach(a,bid);await attach(b,aid);
 await transport(c,b,cid,bid,origin);await attach(c,bid);await attach(b,cid);
 assert.deepEqual(await query(a,bid),[]);
 async function excess(session,id,index){
  await evaluate(session,`(async()=>{const {randomNonce}=await import('/src/identity/identity.mjs');r2.node.live(${JSON.stringify(id)}).link.sendDiscovery(JSON.stringify({v:0,type:"NEIGHBOR_QUERY",id:randomNonce(),body:{limit:1}}));return true})()`);
  await until(()=>evaluate(b,`r2.peers[${index}].closed`),"rate-denied channel closed");
 }
 await excess(a,bid,0);assert.equal((await stats(b)).frames,1);
 assert.deepEqual(await query(c,bid),[]);assert.equal((await stats(b)).frames,2);
 await evaluate(a,`(()=>{r2.node.detach(${JSON.stringify(bid)});r2.peer.close();return true})()`);
 await evaluate(b,`(()=>{r2.node.detach(${JSON.stringify(aid)});return true})()`);
 await transport(a,b,aid,bid,origin);await attach(a,bid);await attach(b,aid);
 await excess(a,bid,2);assert.equal((await stats(b)).frames,2);
 await evaluate(a,`(()=>{r2.node.detach(${JSON.stringify(bid)});r2.peer.close();return true})()`);
 await evaluate(b,`(()=>{r2.node.detach(${JSON.stringify(aid)});r2.time=2000;return true})()`);
 await transport(a,b,aid,bid,origin);await attach(a,bid);await attach(b,aid);
 assert.deepEqual(await query(a,bid),[]);assert.deepEqual(await query(c,bid),[]);
 assert.equal((await stats(b)).frames,4);
 await evaluate(b,"r2.time=1999");
 await excess(a,bid,3);assert.equal((await stats(b)).frames,4);
 const rate=await evaluate(b,"r2.node.rateStats()");
 assert.deepEqual(rate,{enabled:true,denied:2});
 console.log(JSON.stringify({case:"SR07d-rate-reservation",browser:info.Browser,physicalHosts:1,tabs:3,authenticatedSessions:4,controlledClock:true,ordinaryExhaustionClosed:true,reservedContinues:true,reconnectNoReset:true,refillWorks:true,rollbackRejected:true,rate,stats:await stats(b),manualSignaling:false,preprovisionedMailbox:true}));
 for(const session of [a,b,c])await evaluate(session,"(()=>{r2.node.close();for(const p of r2.peers)p.close();return true})()");
}catch(e){console.error(e.message);process.exitCode=1}
finally{
 ws?.close();for(const p of pending.values())clearTimeout(p.timer);
 chrome?.kill();if(chrome&&chrome.exitCode===null)await Promise.race([once(chrome,"exit").catch(()=>{}),pause(2000)]);
 await stop(server);await stop(alternate);await rm(profile,{recursive:true,force:true,maxRetries:3, retryDelay:200}).catch(()=>{});
}
