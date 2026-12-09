// Opt-in local software WebGPU experiment; no npm dependencies.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {readFile,mkdtemp,rm,access} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
if(process.env.SYNAPSE_GPU_LAB!=='1')throw Error('Explicit opt-in required: SYNAPSE_GPU_LAB=1');
const root=resolve(import.meta.dirname,'../..');
const paths=[
  'research/p3-r10/index.html','research/p3-r10/experiment.mjs',
  'research/p3-r09/cpu-reference.mjs','research/p3-r08/initialize.mjs',
  'research/p3-r07/controlled-device.mjs','research/p3-r06/gpu-budget.mjs',
  'research/p3-r05/preflight.mjs',
  ...['dense.js','tokenizer.js','safetensors.js','wgsl/base.js','compile.js','wgsl/prune.js','wgsl/coop.js','gguf.js','wgsl/dense.js'].map(p=>'research/p3-r03/vendor/pooled/engine/'+p)
];
const allowed=new Set(paths.map(p=>'/'+p));
const server=createServer(async(req,res)=>{
  if(req.method!=='GET'||!allowed.has(req.url)){res.writeHead(404);res.end();return;}
  try{const bytes=await readFile(join(root,req.url));res.writeHead(200,{
    'Content-Type':req.url.endsWith('.html')?'text/html; charset=utf-8':'text/javascript; charset=utf-8',
    'Cache-Control':'no-store'});res.end(bytes);}
  catch{res.writeHead(500);res.end();}
});
let exe;
for(const path of [process.env.CHROME_BIN,'/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium','/usr/bin/chromium-browser',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe','C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'].filter(Boolean)){
  try{await access(path);exe=path;break;}catch{}
}
assert.ok(exe,'Chrome/Chromium required');
const profile=await mkdtemp(join(tmpdir(),'synapse-webgpu-'));
let chrome,ws;
const pending=new Map();let serial=0;
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,ms){
  const deadline=Date.now()+ms;
  while(Date.now()<deadline){const v=await fn();if(v)return v;await pause(100);}
  throw Error('browser experiment deadline exceeded');
}
function cmd(method,params={},sessionId){
  return new Promise((resolve,reject)=>{
    const id=++serial,timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method));},10000);
    pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}));
  });
}
async function evaluate(s,expression){
  const r=await cmd('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true},s);
  if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);
  return r.result.value;
}
let chromeStderr='';
const deadline=setTimeout(()=>chrome?.kill('SIGKILL'),55000);
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  chrome=spawn(exe,['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-background-networking',
    '--no-first-run','--no-default-browser-check','--enable-unsafe-webgpu','--enable-unsafe-swiftshader',
    '--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:['ignore','ignore','pipe']});
  chrome.stderr?.on('data',d=>{if(chromeStderr.length<4096)chromeStderr+=d.toString();});
  chrome.on('error',e=>{chromeStderr+='\nspawn error: '+e.message;});
  const port=await until(async()=>{
    if(chrome.exitCode!==null)throw Error('Chrome exited early ('+chrome.exitCode+'): '+chromeStderr);
    try{const p=(await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0].trim();return /^\d+$/.test(p)?p:false;}catch{return false;}
  },20000).catch(e=>{throw Error(e.message+(chromeStderr?'\nChrome stderr: '+chromeStderr:''));});
  const info=await (await fetch('http://127.0.0.1:'+port+'/json/version')).json();
  ws=new WebSocket(info.webSocketDebuggerUrl);await once(ws,'open');
  ws.addEventListener('message',e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(!p)return;
    pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);});
  const {targetId}=await cmd('Target.createTarget',{url:'about:blank'});
  const {sessionId:s}=await cmd('Target.attachToTarget',{targetId,flatten:true});
  await cmd('Page.enable',{},s);
  await cmd('Page.navigate',{url:'http://127.0.0.1:'+server.address().port+'/research/p3-r10/index.html'},s);
  await until(()=>evaluate(s,"document.readyState==='complete' && !!document.getElementById('run')"),10000);
  await evaluate(s,"document.getElementById('run').click();true");
  const result=await until(async()=>{const x=await evaluate(s,"document.getElementById('result').textContent");
    try{return JSON.parse(x);}catch{return false;}},35000);
  console.log(JSON.stringify({browser:info.Browser,...result}));
  assert.equal(result.status,'passed',result.error);
  assert.equal(result.mode,'software-fallback-webgpu');
  assert.equal(result.adapter.isFallbackAdapter,true);
  assert.equal(result.comparison.compared,96);
  assert.equal(result.comparison.passed,true);
  assert.equal(result.statsAfterClose.activeCount,0);
}finally{
  clearTimeout(deadline);
  for(const p of pending.values())clearTimeout(p.timer);
  ws?.close();
  if(chrome&&chrome.exitCode===null){chrome.kill('SIGKILL');await Promise.race([once(chrome,'exit'),pause(2000)]);}
  server.closeAllConnections();await new Promise(r=>server.close(r));await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}
