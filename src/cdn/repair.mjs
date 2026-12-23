// G4 local, opt-in pull repair. A placement plan is not proof of remote availability.
import {planPlacement} from "./placement.mjs";
import {verifyManifest,verifyChunk} from "../dna/manifest.mjs";
import {check,validId} from "../discovery/contacts.mjs";
const MAX_SOURCES=2;
async function localVerified(replica,pin,now){
 const b=replica.bundle;
 if(!b?.pin||b.pin.genesis!==pin.genesis||b.pin.networkId!==pin.networkId)return false;
 try{const manifest=await verifyManifest(b.wire,pin,now);for(const d of manifest.chunks)await verifyChunk(b.chunks.get(d.hash),d);return true}catch{return false}
}
export async function repairLocal(replica,observations,{pin,bytes,mode="adaptive",previous=[],now=Date.now,allow=()=>false}={}){
 check(replica?.node&&typeof allow==="function"&&typeof now==="function","Invalid repair configuration");
 check(pin&&typeof pin==="object","Trusted pin required");validId(pin.genesis);validId(pin.networkId);
 const local=replica.node.identity.peerId;
 const consent=()=>!replica.closed&&!replica.node.closed&&replica.serve===true&&allow()===true;
 if(!consent())return {status:"not-consented",attempts:[],localVerified:false};
 check(Array.isArray(observations)&&observations.length<=64,"Observation cap");
 const time=now(),verified=await localVerified(replica,pin,time);
 if(!consent())return {status:"not-consented",attempts:[],localVerified:false};
 const peers=observations.map(p=>{
  if(p.id===local)return {...p,verified,consent:p.consent===true&&consent()};
  let reachable=false;try{replica.node.live(p.id);reachable=true}catch{}
  return {...p,reachable:p.reachable===true&&reachable};
 });
 const plan=planPlacement(peers,{bytes,mode,previous,now:time});
 if(!plan.selected.includes(local))return {status:"not-selected",attempts:[],localVerified:verified,plan};
 if(verified)return {status:"already-verified",attempts:[],localVerified:true,plan};
 const attempts=[];
 for(const source of plan.sources.filter(id=>id!==local).slice(0,MAX_SOURCES)){
  if(!consent())return {status:"not-consented",attempts,localVerified:false,plan};
  try{
   await replica.replicate(source,pin,{allow:consent,maxBytes:bytes});
   check(consent()&&await localVerified(replica,pin,now())&&consent(),"Repair verification failed");
   attempts.push({source,outcome:"verified"});
   return {status:"repaired",attempts,localVerified:true,plan};
  }catch{attempts.push({source,outcome:"failed"})}
 }
 return {status:consent()?"unavailable":"not-consented",attempts,localVerified:false,plan};
}
