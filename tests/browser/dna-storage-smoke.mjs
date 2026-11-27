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
const routes=new Set(["/lab/webrtc/index.html","/lab/webrtc/style.css","/lab/webrtc/app.mjs","/src/identity/identity.mjs","/src/transport/session.mjs","/src/transport/benchmark.mjs","/src/discovery/contacts.mjs","/src/discovery/node.mjs","/src/discovery/introductions.mjs","/src/dna/manifest.mjs","/src/dna/replica.mjs","/src/dna/storage.mjs"]);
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
  const A=await tab(url);
  const pin=await evaluate(A.sessionId,`(async()=>{const {createIdentity}=await import('/src/identity/identity.mjs');const {createPersistentDNA}=await import('/src/dna/manifest.mjs');const {openDNAStore,persistDNA}=await import('/src/dna/storage.mjs');const g=await createIdentity();const b=await createPersistentDNA(g,[new Uint8Array([1,2,3]),new Uint8Array(768).fill(17)]);const pin={genesis:g.peerId,networkId:b.networkId};const db=await openDNAStore();await persistDNA(db,b,pin,{allow:()=>true});db.close();return pin})()`);
  await cmd("Target.closeTarget",{targetId:A.targetId});
  const B=await tab(url);
  const restored=await evaluate(B.sessionId,`(async()=>{const {openDNAStore,restoreDNA,removeDNA}=await import('/src/dna/storage.mjs');const pin=${JSON.stringify(pin)};const db=await openDNAStore();const b=await restoreDNA(db,pin,Date.now()+365*86400000);if(!b)throw Error("Missing persisted DNA");const result={sameNetwork:b.pin.networkId===pin.networkId,chunks:b.chunks.size};await removeDNA(db);result.removed=(await restoreDNA(db,pin))===null;db.close();return result})()`);
  assert.deepEqual(restored,{sameNetwork:true,chunks:2,removed:true});
  console.log(JSON.stringify({case:"G5-indexeddb",browser:info.Browser,originalTabClosed:true,freshSameOriginTab:true,futureClockSimulatedDays:365,...restored,deviceReboot:false,originAvailable:true}));
}catch(e){console.error(e.message);process.exitCode=1}
finally{
 ws?.close();for(const p of pending.values())clearTimeout(p.timer);
 chrome?.kill();if(chrome&&chrome.exitCode===null)await Promise.race([once(chrome,"exit").catch(()=>{}),pause(2000)]);
 if(server.listening){server.closeAllConnections();await new Promise(r=>server.close(r));}await rm(profile,{recursive:true,force:true,maxRetries:3,retryDelay:200}).catch(()=>{});
}
