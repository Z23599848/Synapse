// C1: actual Chromium, two tabs, same host; no external dependencies.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtemp,readFile,rm,access} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {createServer} from "node:http";
import {once} from "node:events";
import {performance} from "node:perf_hooks";
import {summarizeTrace} from "../support/handshake-trace-summary.mjs";

const root=resolve(import.meta.dirname,"../..");
const routes=new Set(["/lab/webrtc/index.html","/lab/webrtc/style.css","/lab/webrtc/app.mjs","/src/identity/identity.mjs","/src/transport/session.mjs","/src/transport/benchmark.mjs","/src/discovery/contacts.mjs","/src/discovery/node.mjs","/src/discovery/introductions.mjs","/src/dna/manifest.mjs","/src/dna/replica.mjs"]);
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
  const outcomes=[];
  for(let attempt=1;attempt<=5;attempt++){
    let A,B,stage="load";const started=performance.now();
    try{
      A=await tab(url);B=await tab(url);
      stage="offer";const offer=await setupPair(A.sessionId,B.sessionId);
      stage="answer";await set(B.sessionId,"incoming",offer);await click(B.sessionId,"answer");
      const answer=await until(()=>read(B.sessionId,"outgoing","value"),"signed answer",40000);
      stage="accept";await set(A.sessionId,"incoming",answer);await click(A.sessionId,"accept");
      stage="ready";await until(async()=>await read(A.sessionId,"status")==="ready"&&await read(B.sessionId,"status")==="ready","both channels",40000);
      stage="ping";await cmd("Target.activateTarget",{targetId:A.targetId});
      await until(()=>evaluate(A.sessionId,"!document.hidden && !document.getElementById('ping').disabled"),"visible ping");
      await click(A.sessionId,"ping");await until(async()=>/^Sample 1:/.test(await read(A.sessionId,"result")),"ping");
      // Freeze the original end-to-end time before optional diagnostic collection.
      const result={attempt,ok:true,elapsedMs:Math.round(performance.now()-started)};
      outcomes.push(result);console.log(JSON.stringify({case:"R1-handshake",...result}));
      // Measure local diagnostic intervals independently for both peers; do not
      // infer open-event source or poll wakeups from the bounded event history.
      const samples=await Promise.allSettled([A,B].map(x=>evaluate(x.sessionId,"import('/lab/webrtc/app.mjs').then(m=>m.transportDiagnostics())")));
      const peers=samples.map((sample,i)=>({role:i===0?"initiator":"responder",...(sample.status==="fulfilled"?summarizeTrace(sample.value):{usable:false,reason:"diagnostic-unavailable"})}));
      console.log(JSON.stringify({case:"R1-handshake-diagnostics",attempt,peers}));
    }catch(e){
      const traces=await Promise.allSettled([A,B].filter(Boolean).map(x=>evaluate(x.sessionId,"import('/lab/webrtc/app.mjs').then(m=>m.transportDiagnostics())")));
      const result={attempt,ok:false,stage,elapsedMs:Math.round(performance.now()-started),traces:traces.map(x=>x.status==="fulfilled"?x.value:null)};outcomes.push(result);console.error(JSON.stringify({case:"R1-handshake",...result}));
    }finally{
      for(const x of [A,B].filter(Boolean))await cmd("Target.closeTarget",{targetId:x.targetId}).catch(()=>{});
    }
  }
  const passed=outcomes.filter(x=>x.ok).length;
  console.log(JSON.stringify({case:"R1-summary",attempts:outcomes.length,passed,failed:outcomes.length-passed,physicalHosts:1,browser:info.Browser}));
  assert.equal(passed,5,"Repeated handshake reliability target not met");
}catch(e){console.error(e.message);process.exitCode=1}
finally{
 ws?.close();for(const p of pending.values())clearTimeout(p.timer);
 chrome?.kill();if(chrome&&chrome.exitCode===null)await Promise.race([once(chrome,"exit").catch(()=>{}),pause(2000)]);
 if(server.listening){server.closeAllConnections();await new Promise(r=>server.close(r));}await rm(profile,{recursive:true,force:true,maxRetries:3,retryDelay:200}).catch(()=>{});
}
