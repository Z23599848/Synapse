// Test-only loopback mailbox. No production or public service.
import {createServer} from "node:http";
import {createServer as createTLS} from "node:https";
import {randomBytes,timingSafeEqual} from "node:crypto";
import {once} from "node:events";
const MAX=65536,MAX_BODY=MAX*6+256;
const token=()=>randomBytes(32).toString("base64url");
function eq(a,b){const x=Buffer.from(a??""),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y)}
export async function createMailbox({origins,ttlMs=60000,tls,acquire,clock=Date.now,roleAllowed=()=>false,probeAvailable=()=>true,signalStatus=()=>204}){
 const offerToken=token(),answerToken=token(),expires=clock()+ttlMs;
 let offer=null,answer=null,offerSent=false,offerTaken=false,answerSent=false,answerTaken=false,requests=0;
 const granted=new Map();let issuing=false;
 const managed=typeof acquire==='function';
 const validRole=role=>{if(!managed)return 200;const lease=granted.get(role);if(!lease)return 403;if(lease.revoked)return 403;if(clock()>=lease.expires)return 410;let allowed=false;try{allowed=roleAllowed(role,lease.request)===true}catch{}if(!allowed){lease.revoked=true;offer=answer=null;return 403}return 200};
 const roleStatus=role=>{if(clock()>=expires){offer=answer=null;return 410}return validRole(role)};
 const handler=async(req,res)=>{
  const origin=req.headers.origin;if(origin&&origins.includes(origin)){res.setHeader("Access-Control-Allow-Origin",origin);res.setHeader("Vary","Origin")}
  res.setHeader("Cache-Control","no-store");res.setHeader("X-Content-Type-Options","nosniff");
  const end=(status,body="")=>{res.writeHead(status,{"Content-Type":"text/plain; charset=utf-8"});res.end(body)};
  if(origin&&!origins.includes(origin)){end(403);return}
  if(req.url==="/capability"&&tls&&typeof acquire==="function"){
   if(req.method==="OPTIONS"){res.setHeader("Access-Control-Allow-Methods","POST");res.setHeader("Access-Control-Allow-Headers","Content-Type");end(204);return}
   if(req.method!=="POST"||clock()>=expires||granted.size>=2||issuing){end(403);return}
   if(++requests>1000){end(429);return}
   issuing=true;
   try{const chunks=[];let n=0;for await(const chunk of req){n+=chunk.length;if(n>16384){end(413);return}chunks.push(chunk)}
    const x=JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if(!x||Object.keys(x).length!==2||typeof x.request!=="string"||typeof x.route!=="string"){end(400);return}
    const role=JSON.parse(x.request)?.body?.role;if(!["offer","answer"].includes(role)||granted.has(role)){end(403);return}
    const request=Object.freeze({...JSON.parse(x.request).body});
    if(roleAllowed(role,request)!==true){end(403);return}
    const expectedToken=role==="offer"?offerToken:answerToken;
    const grant=await acquire(x,expectedToken,role),body=JSON.parse(grant)?.body;
    if(!body||body.role!==role||body.token!==expectedToken||!Number.isSafeInteger(body.expires)||!Number.isSafeInteger(request.expires)||body.expires>request.expires||body.expires>clock()+15000||body.expires<=clock()||clock()>=expires||roleAllowed(role,request)!==true){end(403);return}
    granted.set(role,{expires:Math.min(expires,body.expires),request,revoked:false});end(200,grant);
   }catch{if(!res.headersSent)end(403)}finally{issuing=false}return;
  }
  if(req.url!=="/mailbox"){end(403);return}
  if(req.method==="OPTIONS"){res.setHeader("Access-Control-Allow-Methods","POST");res.setHeader("Access-Control-Allow-Headers","Authorization, Content-Type");end(204);return}
  if(req.method!=="POST"){end(405);return}
  const auth=req.headers.authorization;const isOffer=eq(auth,"Bearer "+offerToken),isAnswer=eq(auth,"Bearer "+answerToken);
  if(!isOffer&&!isAnswer){end(403);return}
  const role=isOffer?'offer':'answer';const initialStatus=roleStatus(role);if(initialStatus!==200){end(initialStatus);return}
  if(++requests>1000){end(429);return}
  try{
   const chunks=[];let n=0;for await(const chunk of req){n+=chunk.length;if(n>MAX_BODY){end(413);return}chunks.push(chunk)}
   const x=JSON.parse(Buffer.concat(chunks).toString("utf8"));
   if(!x||Object.keys(x).length!==2||typeof x.action!=="string"||typeof x.wire!=="string"||Buffer.byteLength(x.wire)>MAX){end(400);return}
   const currentStatus=roleStatus(role);if(currentStatus!==200){end(currentStatus);return}
   if(x.action==="probe"&&!x.wire){end(probeAvailable(role)===true?204:503);return}
   const status=signalStatus(role,x.action,{offerSent,offerTaken,answerSent,answerTaken});if(status!==204){end(status);return}
   if(isOffer&&x.action==="offer"&&x.wire){if(offerSent){end(409);return}offerSent=true;offer=x.wire;end(204);return}
   if(isAnswer&&x.action==="take-offer"&&!x.wire){if(offerTaken){end(409);return}if(!offerSent){end(204);return}offerTaken=true;const value=offer;offer=null;end(200,value);return}
   if(isAnswer&&x.action==="answer"&&x.wire){if(!offerTaken||answerSent){end(409);return}answerSent=true;answer=x.wire;end(204);return}
   if(isOffer&&x.action==="take-answer"&&!x.wire){if(answerTaken){end(409);return}if(!answerSent){end(204);return}answerTaken=true;const value=answer;answer=null;end(200,value);return}
   end(403);
  }catch{if(!res.headersSent)end(400)}
 };
 const server=tls?createTLS(tls,handler):createServer(handler);
 const timer=setTimeout(()=>{offer=answer=null},ttlMs);timer.unref();
 server.listen(0,"127.0.0.1");await once(server,"listening");const url=(tls?"https":"http")+"://127.0.0.1:"+server.address().port+"/mailbox";
 return {offer:{url,token:offerToken},answer:{url,token:answerToken},stats:()=>({offerSent,offerTaken,answerSent,answerTaken,requests,grants:granted.size}),revoke:role=>{const lease=granted.get(role);if(lease){lease.revoked=true;offer=answer=null}},close:async()=>{clearTimeout(timer);offer=answer=null;if(server.listening){server.closeAllConnections();await new Promise(r=>server.close(r))}}};
}
