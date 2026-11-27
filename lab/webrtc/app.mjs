import {createIdentity} from "../../src/identity/identity.mjs";
import {PeerLab,LIMITS} from "../../src/transport/session.mjs";
import {summarize,iceConfig,measure} from "../../src/transport/benchmark.mjs";
const $=id=>document.getElementById(id);
let identity=null,lab=null,busy=false,epoch=0;
const status=s=>{$("status").textContent=s};
// Redacted diagnostics accessible to the local test harness, no addresses or SDP.
export function transportDiagnostics(){return lab?.diagnostics()??null}
function refresh(){
  for(const id of ["identity","offer","answer","accept","ping","stats"])$(id).disabled=busy;
  $("identity").disabled=busy||!!lab;
  $("offer").disabled=busy||!identity||!!lab;
  $("answer").disabled=busy||!identity||!!lab;
  $("accept").disabled=busy||lab?.state!=="waiting-answer";
  $("ping").disabled=busy||document.hidden||lab?.state!=="ready";
  $("stats").disabled=busy||lab?.state!=="ready";
  $("benchmark").disabled=busy||document.hidden||lab?.state!=="ready"||(lab?.protocol?.samples.length??0)>=LIMITS.samples;
  $("mode").disabled=busy||!!lab;
  $("ice").disabled=busy||!!lab||$("mode").value==="host";
  for(const id of ["iceUser","iceSecret"])$(id).disabled=busy||!!lab||$("mode").value!=="turn";
  $("peer").disabled=!!lab||busy;
}
function createLab(){
  const current=epoch;
  const config=iceConfig($("mode").value,$("ice").value.trim(),$("iceUser").value,$("iceSecret").value);
  $("iceSecret").value="";
  lab=new PeerLab(identity,$("peer").value.trim(),{...config,onStatus:s=>{if(current===epoch){status(s);refresh()}},onSample:(ms,n)=>{if(current===epoch)$("result").textContent="Sample "+n+": "+ms.toFixed(2)+" ms RTT"}});
  return lab;
}
function run(id,fn){$(id).addEventListener("click",async()=>{
  if(busy)return;
  const current=epoch;busy=true;refresh();
  try{await fn(current)}catch(e){if(current===epoch)status(e.message)}
  finally{if(current===epoch){busy=false;refresh()}}
})}
function output(current,value){if(current===epoch)$("outgoing").value=value}
run("identity",async current=>{if(!globalThis.isSecureContext||!crypto.subtle)throw Error("Secure context required");const next=await createIdentity();if(current!==epoch)return;identity=next;$("local").textContent=identity.peerId;status("Identity generated")});
run("offer",async current=>output(current,await createLab().offer()));
run("answer",async current=>output(current,await createLab().answer($("incoming").value)));
run("accept",async()=>lab.accept($("incoming").value));
run("ping",async()=>lab.ping());
run("benchmark",async current=>{
  const active=lab;
  const result=await measure({ping:()=>active.ping(),max:LIMITS.samples-active.protocol.samples.length,shouldContinue:()=>current===epoch&&!document.hidden&&active.state==="ready"});
  if(current!==epoch)return;
  const stats=await active.stats();
  if(current===epoch)$("result").textContent=JSON.stringify({...stats,mode:$("mode").value,summary:summarize(stats.samples),stopped:result.stopped},null,2);
});
run("stats",async current=>{const result=await lab.stats();if(current===epoch)$("result").textContent=JSON.stringify({...result,mode:$("mode").value,summary:summarize(result.samples)},null,2)});
function close(){epoch++;lab?.close();lab=null;identity=null;busy=false;$("local").textContent="Not generated";for(const id of ["peer","incoming","outgoing","ice","iceUser","iceSecret"])$(id).value="";$("result").textContent="";status("Closed; generate a new identity for a new session");refresh()}
$("close").addEventListener("click",close);$("mode").addEventListener("change",refresh);document.addEventListener("visibilitychange",refresh);window.addEventListener("pagehide",close);refresh();
