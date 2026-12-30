// P1 lab: automatic signaling over a separately trusted, one-shot mailbox.
import {SIGNAL_MAX_BYTES,digest,encode64,decode64} from "../identity/identity.mjs";
import {check,exact,validId} from "./contacts.mjs";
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
 if(res.status===410||res.status===503){await res.body?.cancel().catch(()=>{});live(allow,deadline);throw new MailboxUnavailable(res.status)}
 if(res.status!==200){await res.body?.cancel().catch(()=>{});throw Error("Mailbox rejected request ("+res.status+")")}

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
  if(res.status===410||res.status===503){attempts.push({index:i,status:"unavailable"});await res.body?.cancel().catch(()=>{});continue}
  await res.body?.cancel().catch(()=>{});
  throw Error("Mailbox probe rejected ("+res.status+")");
 }
 throw Error("No reachable trusted mailbox");
}

// SR-05a: bilateral preflight. Exchange signed reports through a separately
// authorized control path; never send mailbox tokens or SDP through that path.
const reportFields=["v","plan","round","sender","recipient","available","issued","expires"];
const reportAlg={name:"ECDSA",hash:"SHA-256"};
export const COORDINATED_LIMITS=Object.freeze({ttl:15000,wire:2048});
const reportBytes=b=>enc.encode(JSON.stringify(["synapse/p1/route-preflight/v1",...reportFields.map(k=>b[k])]));
function reportTime(b,now){
 check(Number.isSafeInteger(now)&&Number.isSafeInteger(b.issued)&&Number.isSafeInteger(b.expires)&&b.issued<=now+5000&&b.expires>now&&b.expires>b.issued&&b.expires-b.issued<=COORDINATED_LIMITS.ttl,"Expired or invalid preflight report");
}
async function probeAvailability(c,allow){
 check(allow()===true,"Rendezvous consent required");
 let res;
 try{res=await fetch(c.url,{method:"POST",headers:{"Content-Type":"application/json","Authorization":"Bearer "+c.token},body:JSON.stringify({action:"probe",wire:""}),credentials:"omit",cache:"no-store",redirect:"error",referrerPolicy:"no-referrer",signal:AbortSignal.timeout(ROUTE_LIMITS.probeMs)})}
 catch{check(allow()===true,"Rendezvous consent required");return false}
 check(allow()===true,"Rendezvous consent required");
 if(res.status===204)return true;
 await res.body?.cancel().catch(()=>{});
 if(res.status===410||res.status===503)return false;
 throw Error("Mailbox probe rejected ("+res.status+")");
}
export async function prepareCoordinatedSelection(identity,routes,{networkId,offerPeer,answerPeer,round,allow=()=>false,clock=Date.now}={}){
 for(const id of [networkId,offerPeer,answerPeer,identity.peerId])validId(id);
 decode64(round,16);check(offerPeer!==answerPeer&&[offerPeer,answerPeer].includes(identity.peerId),"Invalid preflight participants");
 check(typeof allow==="function"&&allow()===true&&typeof clock==="function","Rendezvous consent required");
 check(Array.isArray(routes)&&routes.length>=1&&routes.length<=ROUTE_LIMITS.routes,"Mailbox route budget");
 const candidates=routes.map(config);check(new Set(candidates.map(c=>c.url)).size===candidates.length,"Duplicate mailbox route");
 const peer=identity.peerId===offerPeer?answerPeer:offerPeer;
 const plan=await digest(enc.encode(JSON.stringify(["synapse/p1/route-plan/v1",networkId,offerPeer,answerPeer,round,candidates.map(c=>c.url)])));
 const available=[];
 for(const c of candidates)available.push(await probeAvailability(c,allow));
 const issued=clock(),body={v:1,plan,round,sender:identity.peerId,recipient:peer,available,issued,expires:issued+COORDINATED_LIMITS.ttl};
 reportTime(body,issued);check(allow()===true,"Rendezvous consent required");
 const report=JSON.stringify({body,spki:identity.spki,signature:encode64(await crypto.subtle.sign(reportAlg,identity.privateKey,reportBytes(body)))});
 check(enc.encode(report).length<=COORDINATED_LIMITS.wire,"Preflight report cap");reportTime(body,clock());check(allow()===true,"Rendezvous consent required");
 let used=false;
 return Object.freeze({report,async select(remote){
  check(!used,"Preflight selection already consumed");used=true;
  check(allow()===true,"Rendezvous consent required");reportTime(body,clock());
  check(typeof remote==="string"&&remote.length<=COORDINATED_LIMITS.wire&&enc.encode(remote).length<=COORDINATED_LIMITS.wire,"Preflight report cap");
  const x=JSON.parse(remote);check(exact(x,["body","spki","signature"])&&exact(x.body,reportFields),"Invalid preflight report");
  const b=x.body;
  check(b.v===1&&b.plan===plan&&b.round===round&&b.sender===peer&&b.recipient===identity.peerId,"Preflight plan or peer mismatch");
  check(Array.isArray(b.available)&&b.available.length===candidates.length&&b.available.every(v=>typeof v==="boolean"),"Invalid preflight availability");
  reportTime(b,clock());
  const spki=decode64(x.spki,91);check(await digest(spki)===peer,"Preflight key mismatch");
  const key=await crypto.subtle.importKey("spki",spki,{name:"ECDSA",namedCurve:"P-256"},false,["verify"]);
  check(await crypto.subtle.verify(reportAlg,key,decode64(x.signature,64),reportBytes(b)),"Invalid preflight signature");
  reportTime(body,clock());reportTime(b,clock());check(allow()===true,"Rendezvous consent required");
  const index=available.findIndex((v,i)=>v&&b.available[i]);
  check(index>=0,"No jointly reachable trusted mailbox");
  return {mailbox:{...candidates[index]},index};
 }});
}

// SR-05b: only explicit mailbox unavailability is eligible for coordinated retry.
class MailboxUnavailable extends Error{
 constructor(status){super("Mailbox unavailable ("+status+")");this.name="MailboxUnavailable"}
}
const outcomeFields=["v","plan","round","attempt","sender","recipient","status","session","issued","expires"];
const outcomeBytes=b=>enc.encode(JSON.stringify(["synapse/p1/attempt-outcome/v1",...outcomeFields.map(k=>b[k])]));
export const RETRY_LIMITS=Object.freeze({attempts:2,exchangeMs:10000});
async function exchangeBounded(exchange,wire,attempt){
 const controller=new AbortController();let timer;
 try{return await Promise.race([
  Promise.resolve().then(()=>exchange(wire,{attempt,signal:controller.signal})),
  new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(Error("Retry control exchange timeout"))},RETRY_LIMITS.exchangeMs)})
 ])}finally{clearTimeout(timer);controller.abort()}
}
export async function runCoordinatedRetry(identity,routes,{networkId,offerPeer,answerPeer,round,allow=()=>false,createPeer,exchange,clock=Date.now}={}){
 for(const id of [networkId,offerPeer,answerPeer,identity.peerId])validId(id);
 decode64(round,16);check(offerPeer!==answerPeer&&[offerPeer,answerPeer].includes(identity.peerId),"Invalid retry participants");
 check(typeof allow==="function"&&allow()===true,"Rendezvous consent required");
 check(typeof createPeer==="function"&&typeof exchange==="function"&&typeof clock==="function","Retry control path and peer factory required");
 check(Array.isArray(routes)&&routes.length===RETRY_LIMITS.attempts,"Retry route budget");
 const candidates=routes.map(config);
 check(new Set(candidates.map(c=>c.url)).size===candidates.length&&new Set(candidates.map(c=>c.token)).size===candidates.length,"Retry requires distinct mailbox configurations");
 const isOffer=identity.peerId===offerPeer,other=isOffer?answerPeer:offerPeer;
 const plan=await digest(enc.encode(JSON.stringify(["synapse/p1/retry-plan/v1",networkId,offerPeer,answerPeer,round,candidates.map(c=>c.url)])));
 const seen=new Set(),sessions=new Set();
 for(let attempt=0;attempt<candidates.length;attempt++){
  check(allow()===true,"Rendezvous consent required");
  const peer=createPeer();let keep=false;
  try{
   check(peer&&typeof peer.close==="function"&&peer.identity===identity&&peer.peerId===other&&peer.state==="new"&&!peer.closed&&peer.session===null&&!seen.has(peer),"Fresh pinned peer required");
   seen.add(peer);
   let status="ready",session=null;
   try{
    await (isOffer?offerViaMailbox:answerViaMailbox)(peer,candidates[attempt],{allow});
    check(peer.state==="ready"&&!peer.closed,"Peer not ready");
    session=peer.session;decode64(session,16);check(!sessions.has(session),"Repeated session");
   }catch(e){status=e instanceof MailboxUnavailable?"unavailable":"fatal";session=null;peer.close("Attempt failed")}
   if(peer.session!==null){check(!sessions.has(peer.session),"Repeated session");sessions.add(peer.session)}
   check(allow()===true,"Rendezvous consent required");
   const issued=clock(),body={v:1,plan,round,attempt,sender:identity.peerId,recipient:other,status,session,issued,expires:issued+COORDINATED_LIMITS.ttl};
   reportTime(body,issued);
   const wire=JSON.stringify({body,spki:identity.spki,signature:encode64(await crypto.subtle.sign(reportAlg,identity.privateKey,outcomeBytes(body)))});
   check(enc.encode(wire).length<=COORDINATED_LIMITS.wire,"Retry outcome cap");reportTime(body,clock());check(allow()===true,"Rendezvous consent required");
   const remote=await exchangeBounded(exchange,wire,attempt);
   check(typeof remote==="string"&&remote.length<=COORDINATED_LIMITS.wire&&enc.encode(remote).length<=COORDINATED_LIMITS.wire,"Retry outcome cap");
   const x=JSON.parse(remote);check(exact(x,["body","spki","signature"])&&exact(x.body,outcomeFields),"Invalid retry outcome");
   const b=x.body;check(b.v===1&&b.plan===plan&&b.round===round&&b.attempt===attempt&&b.sender===other&&b.recipient===identity.peerId,"Retry outcome plan or peer mismatch");
   check(["ready","unavailable","fatal"].includes(b.status),"Invalid retry status");
   if(b.status==="ready")decode64(b.session,16);else check(b.session===null,"Invalid retry session");
   reportTime(b,clock());const spki=decode64(x.spki,91);check(await digest(spki)===other,"Retry outcome key mismatch");
   const key=await crypto.subtle.importKey("spki",spki,{name:"ECDSA",namedCurve:"P-256"},false,["verify"]);
   check(await crypto.subtle.verify(reportAlg,key,decode64(x.signature,64),outcomeBytes(b)),"Invalid retry outcome signature");
   reportTime(body,clock());reportTime(b,clock());check(allow()===true,"Rendezvous consent required");
   check(status!=="fatal"&&b.status!=="fatal","Fatal rendezvous outcome");
   if(status==="ready"&&b.status==="ready"){check(session===b.session&&peer.state==="ready"&&!peer.closed,"Retry session mismatch or closed");keep=true;return {peer,index:attempt,attempts:attempt+1}}
  }finally{if(!keep&&peer&&typeof peer.close==="function")peer.close("Discarded rendezvous attempt")}
 }
 throw Error("Retry budget exhausted");
}
