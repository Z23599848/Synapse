// P1/P3 interface sizing experiment. Not a wire contract or runtime import.
// All fields and widths are illustrative; control-frame reserve is a modeling assumption.
// Run with: node advisory/research/compute-transport-budget.mjs
function transportBudget(){
 // All fixture strings ASCII, so JSON string length equals UTF-8 byte length.
 const pin="A".repeat(43),id="A".repeat(22),digest="A".repeat(43),seq=Number.MAX_SAFE_INTEGER;
 const encodedLength=n=>Math.ceil(n*4/3);
 const frame=n=>{const payload=JSON.stringify({v:0,type:"RESEARCH_CHUNK",id,body:{lease:id,model:digest,index:65535,total:65536,offset:4294967295,length:n,digest,bytes:"A".repeat(encodedLength(n))}});return {payload:payload.length,frame:JSON.stringify({v:1,type:"DISCOVERY",session:id,seq,nonce:id,payload}).length}};
 const fit=n=>{const f=frame(n);return f.payload<=3000&&f.frame<=4096};
 let max=0;for(let n=1;n<=3072;n++){if(fit(n))max=n;else break}
 const usableFrames=256-8;
 const rows=[];for(const hidden of [1024,2048,4096])for(const dtypeBytes of [2,4])for(const tokens of [1,16,128]){
 const bytes=hidden*dtypeBytes*tokens,frames=Math.ceil(bytes/max);rows.push({hidden,dtype:dtypeBytes===2?"f16":"f32",tokens,bytes,frames,withinSession:frames<=usableFrames,maxEqualBatches:Math.floor(usableFrames/frames)});
 }
 const assertions=[max>0,fit(max),!fit(max+1),rows.length===18,rows.every(r=>(r.frames-1)*max<r.bytes&&r.frames*max>=r.bytes),rows.some(r=>!r.withinSession),frame(max).payload<=3000,frame(max).frame<=4096];
 if(assertions.some(x=>!x))throw Error("budget assertion");
 return {scope:"ASCII sizing model only; unregistered research envelope, no actual transport, not approved compute protocol",limits:{payload:3000,frame:4096,discoveryPerDirection:256,reservedControlFrames:8,usableFrames},maxChunkBytes:max,atMax:frame(max),atMaxPlusOne:frame(max+1),maxRawOneDirection:usableFrames*max,assertions:assertions.length,rows};
}
console.log(JSON.stringify(transportBudget(),null,2));
