// Local synthetic RTT benchmark; no telemetry or external dependencies.
export function summarize(samples){
  if(!Array.isArray(samples)||Array.from(samples).some(x=>!Number.isFinite(x)||x<0))throw Error("Invalid RTT samples");
  const a=[...samples].sort((x,y)=>x-y),n=a.length;
  if(!n)return {count:0,minMs:null,medianMs:null,p95Ms:null,maxMs:null};
  return {count:n,minMs:a[0],medianMs:n%2?a[(n-1)/2]:(Number.isFinite(a[n/2-1]+a[n/2])?(a[n/2-1]+a[n/2])/2:a[n/2-1]/2+a[n/2]/2),p95Ms:a[Math.ceil(.95*n)-1],maxMs:a[n-1]};
}
export function iceConfig(mode,url="",username="",credential=""){
  if(mode==="host")return {iceServers:[],iceTransportPolicy:"all"};
  const scheme=mode==="stun"?/^stuns?:[^\s]+$/i:mode==="turn"?/^turns?:[^\s]+$/i:null;
  if(!scheme||typeof url!=="string"||!scheme.test(url)||url.length>512)throw Error("Enter a valid ICE URL for the chosen mode");
  if(mode==="stun")return {iceServers:[{urls:url}],iceTransportPolicy:"all"};
  if(typeof username!=="string"||typeof credential!=="string"||!username||!credential||username.length>256||credential.length>512)throw Error("TURN credentials required");
  return {iceServers:[{urls:url,username,credential}],iceTransportPolicy:"relay"};
}
export async function measure({ping,shouldContinue=()=>true,max=100,onSample=()=>{}}){
  if(!Number.isInteger(max)||max<0||max>100)throw Error("Invalid sample limit");
  const samples=[];let stopped=false;
  for(let i=0;i<max;i++){
    if(!shouldContinue()){stopped=true;break}
    const ms=await ping();
    if(!Number.isFinite(ms)||ms<0)throw Error("Invalid ping result");
    samples.push(ms);onSample(ms,samples.length);
  }
  return {samples,stopped,summary:summarize(samples)};
}
