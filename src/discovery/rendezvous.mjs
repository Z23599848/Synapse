// P1 lab: automatic signaling over a separately trusted, one-shot mailbox.
import {SIGNAL_MAX_BYTES} from "../identity/identity.mjs";
import {check,exact} from "./contacts.mjs";
const enc=new TextEncoder();
export const MAILBOX_LIMITS=Object.freeze({timeoutMs:60000,pollMs:150,wireBytes:SIGNAL_MAX_BYTES});
function config(value){
 check(exact(value,["url","token"])&&typeof value.token==="string"&&/^[A-Za-z0-9_-]{43}$/.test(value.token),"Trusted mailbox configuration required");
 const u=new URL(value.url);check((u.protocol==="https:"||(u.protocol==="http:"&&u.hostname==="127.0.0.1"))&&!u.username&&!u.password&&!u.search&&!u.hash&&u.pathname==="/mailbox","Invalid mailbox endpoint");
 return {url:u.href,token:value.token};
}
function live(allow,deadline){check(typeof allow==="function"&&allow()===true,"Rendezvous consent required");check(performance.now()<deadline,"Rendezvous timeout")}
async function readBounded(res){
 check(res.body,"Missing mailbox signal");const reader=res.body.getReader(),parts=[];let n=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;n+=value.byteLength;check(n<=MAILBOX_LIMITS.wireBytes,"Mailbox signal cap");parts.push(value)}
 const bytes=new Uint8Array(n);let i=0;for(const part of parts){bytes.set(part,i);i+=part.length}return new TextDecoder("utf-8",{fatal:true}).decode(bytes);
 }finally{await reader.cancel().catch(()=>{});reader.releaseLock()}
}
async function request(c,action,wire,allow,deadline){
 live(allow,deadline);check(typeof wire==="string"&&enc.encode(wire).length<=MAILBOX_LIMITS.wireBytes,"Mailbox signal cap");
 const res=await fetch(c.url,{method:"POST",headers:{"Content-Type":"application/json","Authorization":"Bearer "+c.token},body:JSON.stringify({action,wire}),credentials:"omit",cache:"no-store",redirect:"error",referrerPolicy:"no-referrer",signal:AbortSignal.timeout(Math.max(1,Math.min(5000,Math.ceil(deadline-performance.now()))))});
 live(allow,deadline);
 if(res.status===204)return null;
 check(res.status===200,"Mailbox rejected request ("+res.status+")");
 return readBounded(res);
}
async function take(c,action,allow,deadline){
 while(true){const wire=await request(c,action,"",allow,deadline);if(wire!==null)return wire;await new Promise(r=>setTimeout(r,MAILBOX_LIMITS.pollMs))}
}
async function ready(peer,allow,deadline){
 while(peer.state!=="ready"){live(allow,deadline);check(!peer.closed,"Peer connection closed");await new Promise(r=>setTimeout(r,50))}
 live(allow,deadline);return peer;
}
export async function offerViaMailbox(peer,mailbox,{allow=()=>false}={}){
 const deadline=performance.now()+MAILBOX_LIMITS.timeoutMs;
 try{live(allow,deadline);const c=config(mailbox),wire=await peer.offer();live(allow,deadline);
 check(await request(c,"offer",wire,allow,deadline)===null,"Unexpected mailbox response");
 const answer=await take(c,"take-answer",allow,deadline);live(allow,deadline);await peer.accept(answer);return await ready(peer,allow,deadline);
 }catch(e){peer.close("Rendezvous failed");throw e}
}
export async function answerViaMailbox(peer,mailbox,{allow=()=>false}={}){
 const deadline=performance.now()+MAILBOX_LIMITS.timeoutMs;
 try{live(allow,deadline);const c=config(mailbox),wire=await take(c,"take-offer",allow,deadline);
 live(allow,deadline);const answer=await peer.answer(wire);live(allow,deadline);
 check(await request(c,"answer",answer,allow,deadline)===null,"Unexpected mailbox response");return await ready(peer,allow,deadline);
 }catch(e){peer.close("Rendezvous failed");throw e}
}

// R7: select from an independently trusted ordered list before exposing SDP.
// Availability is not peer authentication; PeerLab still verifies the pinned endpoint.
export const ROUTE_LIMITS=Object.freeze({routes:4,probeMs:1500});
export async function selectMailbox(routes,{allow=()=>false}={}){
 check(typeof allow==="function"&&allow()===true,"Rendezvous consent required");
 check(Array.isArray(routes)&&routes.length>=1&&routes.length<=ROUTE_LIMITS.routes,"Mailbox route budget");
 const candidates=routes.map(config);
 check(new Set(candidates.map(c=>c.url)).size===candidates.length,"Duplicate mailbox route");
 const attempts=[];
 for(let i=0;i<candidates.length;i++){
  check(allow()===true,"Rendezvous consent required");const c=candidates[i];
  let res;
  try{
   res=await fetch(c.url,{method:"POST",headers:{"Content-Type":"application/json","Authorization":"Bearer "+c.token},body:JSON.stringify({action:"probe",wire:""}),credentials:"omit",cache:"no-store",redirect:"error",referrerPolicy:"no-referrer",signal:AbortSignal.timeout(ROUTE_LIMITS.probeMs)});
  }catch{
   check(allow()===true,"Rendezvous consent required");attempts.push({index:i,status:"unreachable"});continue;
  }
  check(allow()===true,"Rendezvous consent required");
  if(res.status===204){attempts.push({index:i,status:"available"});return {mailbox:c,index:i,attempts}}
  if(res.status===410||res.status===503){attempts.push({index:i,status:"unavailable"});continue}
  await res.body?.cancel().catch(()=>{});
  throw Error("Mailbox probe rejected ("+res.status+")");
 }
 throw Error("No reachable trusted mailbox");
}
