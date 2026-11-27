// Acquire only from an independently approved HTTPS provider. No automatic trust from gossip.
import {check,validId} from "./contacts.mjs";
import {createCapabilityRequest,redeemCapability,CAP_LIMITS} from "./capabilities.mjs";
const enc=new TextEncoder();
async function bounded(res){
 check(res.body,"Missing capability response");const reader=res.body.getReader(),parts=[];let size=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;check(size<=CAP_LIMITS.wire,"Capability wire cap");parts.push(value)}const bytes=new Uint8Array(size);let i=0;for(const p of parts){bytes.set(p,i);i+=p.length}return new TextDecoder("utf-8",{fatal:true}).decode(bytes)}finally{await reader.cancel().catch(()=>{});reader.releaseLock()}
}
export async function acquireCapability(identity,routeWire,{networkId,target,endpoint,role="offer",issuer,providerURL,allow=()=>false,replay}={}){
 validId(issuer);const url=new URL(providerURL),mailbox=new URL(endpoint);
 check(url.protocol==="https:"&&mailbox.protocol==="https:"&&url.origin===mailbox.origin&&url.pathname==="/capability"&&!url.username&&!url.password&&!url.search&&!url.hash&&url.href===providerURL,"Invalid independently approved provider");
 const policy=b=>allow(Object.freeze({...b,issuer,providerURL}))===true;
 const request=await createCapabilityRequest(identity,routeWire,{networkId,target,endpoint,role,allow:policy});
 check(policy(JSON.parse(request).body),"Capability authorization denied");
 const response=await fetch(providerURL,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({request,route:routeWire}),credentials:"omit",redirect:"error",cache:"no-store",referrerPolicy:"no-referrer",signal:AbortSignal.timeout(5000)});
 if(response.status!==200){await response.body?.cancel();throw Error("Capability provider rejected ("+response.status+")")}
 const grant=await bounded(response);
 return redeemCapability(grant,request,routeWire,{issuer,requester:identity.peerId,allow:policy,replay});
}
