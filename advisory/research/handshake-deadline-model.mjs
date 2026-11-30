// ADV-0001-D research-only model; no runtime import or dependency.
// Run: node advisory/research/handshake-deadline-model.mjs
function runModel(){
 const deadline=30000;
 const fixed=Array.from({length:599},(_,i)=>(i+1)*50);
 const coarse=[];let t=0;for(let i=0;;i++){t+=Math.min(25*2**i,250);if(t>=deadline)break;coarse.push(t)}
 const dense=[...coarse.filter(t=>t<29000),...fixed.filter(t=>t>=29000)];
 const profiles=[{name:"ideal",stalls:[]},{name:"mid-and-late-stalls",stalls:[[1980,2130],[28600,28940],[29880,29940]]},{name:"deadline-stall",stalls:[[29780,30080]]}];
 function dispatch(time,stalls){for(const [a,b] of stalls)if(time>=a&&time<b)time=b;return time}
 function ticks(schedule,stalls){return [...new Set([0,...schedule].map(t=>dispatch(t,stalls)))].filter(t=>t<deadline)}
 function next(arr,open){let a=0,b=arr.length;while(a<b){const m=(a+b)>>1;if(arr[m]<open)a=m+1;else b=m}return arr[a]??null}
 function completion(schedule,open,oneWay,stalls){const start=next(schedule,open);if(start===null)return null;const peer=dispatch(start+oneWay,stalls);const done=dispatch(peer+oneWay,stalls);return done<deadline?done:null}
 const rows=[];
 for(const profile of profiles){const a=ticks(fixed,profile.stalls),b=ticks(dense,profile.stalls);for(const oneWay of [0,50,150,500,1000]){let base=0,cand=0,regress=0,improve=0,maxExtra=0,example=null;for(let open=0;open<deadline;open++){const x=completion(a,open,oneWay,profile.stalls),y=completion(b,open,oneWay,profile.stalls);if(x!==null)base++;if(y!==null)cand++;if(x!==null&&y===null){regress++;example??={open,baselineCompleted:x,candidateDetection:next(b,open)}}if(x===null&&y!==null)improve++;if(x!==null&&y!==null)maxExtra=Math.max(maxExtra,y-x)}rows.push({profile:profile.name,oneWay,baselineSuccess:base,candidateSuccess:cand,regress,improve,maxExtra,example})}}
 if(fixed.length!==599||dense.length!==138||rows[0].regress!==0||!rows.some(r=>r.regress>0))throw Error("model invariants failed");
 return {scope:"Idealized persistent-open, two HELLO deliveries, common synthetic event-loop stalls, strict absolute deadline; not real browser timers or transport",fixed:fixed.length,dense:dense.length,rows};
}
console.log(JSON.stringify(runModel(),null,2));
