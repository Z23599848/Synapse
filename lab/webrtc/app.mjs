import {createIdentity} from "../../src/identity/identity.mjs";
import {PeerLab} from "../../src/transport/session.mjs";
const $=id=>document.getElementById(id);
let identity=null,lab=null,busy=false,epoch=0;
const status=s=>{$("status").textContent=s};
function refresh(){
  for(const id of ["identity","offer","answer","accept","ping","stats"])$(id).disabled=busy;
  $("identity").disabled=busy||!!lab;
  $("offer").disabled=busy||!identity||!!lab;
  $("answer").disabled=busy||!identity||!!lab;
  $("accept").disabled=busy||lab?.state!=="waiting-answer";
  $("ping").disabled=busy||lab?.state!=="ready";
  $("stats").disabled=busy||lab?.state!=="ready";
  $("peer").disabled=!!lab||busy;
}
function createLab(){
  const current=epoch;
  lab=new PeerLab(identity,$("peer").value.trim(),{onStatus:s=>{if(current===epoch){status(s);refresh()}},onSample:(ms,n)=>{if(current===epoch)$("result").textContent="Sample "+n+": "+ms.toFixed(2)+" ms RTT"}});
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
run("stats",async current=>{const result=await lab.stats();if(current===epoch)$("result").textContent=JSON.stringify(result,null,2)});
function close(){epoch++;lab?.close();lab=null;identity=null;busy=false;$("local").textContent="Not generated";for(const id of ["peer","incoming","outgoing"])$(id).value="";$("result").textContent="";status("Closed; generate a new identity for a new session");refresh()}
$("close").addEventListener("click",close);document.addEventListener("visibilitychange",()=>{if(document.hidden&&lab)close()});window.addEventListener("pagehide",close);refresh();
