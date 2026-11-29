import assert from "node:assert/strict";
export function deviceLedgerStorage(){
 const state={exists:false,rows:new Map(),writes:0};let tail=Promise.resolve();
 const factory={open(){const req={};queueMicrotask(()=>{
  let upgradeAborted=false;
  const db={version:1,objectStoreNames:{get length(){return state.exists?1:0},contains:k=>state.exists&&k==="scopes"},close(){},createObjectStore(){state.exists=true},
   transaction(name,mode,options){
    assert.equal(name,"scopes");assert.equal(mode,"readwrite");assert.equal(options.durability,"strict");
    let aborted=false,staged,finish;const previous=tail;tail=new Promise(r=>{finish=r});
    const tx={durability:"strict",abort(){if(aborted)return;aborted=true;queueMicrotask(()=>{tx.onabort?.();finish()})},
     objectStore(){return {get(key){const req={};previous.then(()=>{
      if(aborted)return;
      req.result=structuredClone(state.rows.get(key));req.onsuccess?.();
      if(!aborted){if(staged){state.rows.set(staged[0],structuredClone(staged[1]));state.writes++}tx.oncomplete?.();finish()}
     });return req},put(value,key){staged=[key,value]}}}};
    return tx;
   }};
  req.result=db;req.transaction={abort(){upgradeAborted=true;req.error=Error("upgrade aborted")}};
  if(!state.exists)req.onupgradeneeded?.();
  if(upgradeAborted)req.onerror?.();else req.onsuccess?.();
 });return req}};return {factory,state};
}
