// G4 local policy. Observations must be supplied by trusted local measurement.
export const CDN_LIMITS=Object.freeze({peers:64,ttlMs:30000,minSamples:3,replicas:2});
const cap=CDN_LIMITS;
function check(ok,msg){if(!ok)throw Error(msg)}
function finite(x,min,max){return Number.isFinite(x)&&x>=min&&x<=max}
function id(x){return typeof x==="string"&&/^[A-Za-z0-9_-]{1,64}$/.test(x)}
function eligible(p,now,bytes){
 return p.consent===true&&p.reachable===true&&Number.isSafeInteger(p.observedAt)&&p.observedAt<=now&&now-p.observedAt<=cap.ttlMs&&
 finite(p.rttMs,0,60000)&&Number.isInteger(p.samples)&&p.samples>=cap.minSamples&&p.samples<=100&&finite(p.mbps,0.001,100000)&&finite(p.uptime,0,1)&&
 Number.isSafeInteger(p.freeBytes)&&p.freeBytes>=0&&(p.verified===true||p.freeBytes>=bytes);
}
export function planPlacement(peers,{now=Date.now(),bytes,mode="adaptive",previous=[]}={}){
 check(Array.isArray(peers)&&peers.length<=cap.peers,"Peer cap");
 check(Number.isSafeInteger(now)&&Number.isSafeInteger(bytes)&&bytes>0&&bytes<=2**40,"Invalid artifact size/time");
 check(["adaptive","rtt"].includes(mode),"Unknown policy");check(Array.isArray(previous)&&previous.length<=cap.replicas&&[...previous].every(id),"Invalid prior placement");
 const ids=new Set();for(const p of peers){check(p&&id(p.id)&&!ids.has(p.id),"Invalid or duplicate peer");ids.add(p.id)}
 const score=p=>mode==="rtt"?p.rttMs:p.rttMs+(bytes*8/1000)/p.mbps+100*(1-p.uptime);
 const candidates=peers.filter(p=>eligible(p,now,bytes)).map(p=>({id:p.id,verified:p.verified===true,scoreMs:score(p)}));
 candidates.sort((a,b)=>(a.scoreMs*(previous.includes(a.id)?0.9:1))-(b.scoreMs*(previous.includes(b.id)?0.9:1))||(a.id<b.id?-1:a.id>b.id?1:0));
 const selected=candidates.slice(0,cap.replicas),verifiedHolders=candidates.filter(x=>x.verified).map(x=>x.id);
 const preferred=selected.filter(x=>x.verified).map(x=>x.id),sources=[...preferred,...verifiedHolders.filter(id=>!preferred.includes(id))];
 return {selected:selected.map(x=>x.id),sources,copyTo:sources.length?selected.filter(x=>!x.verified).map(x=>x.id):[],verifiedHolders,verifiedSelected:preferred.length,deficit:Math.max(0,cap.replicas-preferred.length),available:sources.length>0};
}
// Never evict an old copy based only on a placement plan.
