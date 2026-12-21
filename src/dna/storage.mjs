// G5 single bounded public-DNA record, origin-local IndexedDB.
import {verifyManifest,verifyChunk,LIMITS} from "./manifest.mjs";
import {check,exact} from "../discovery/contacts.mjs";
const STORE="dna",KEY="genesis",MAX=12288,enc=new TextEncoder();
export async function encodeBundle(bundle,pin,now=Date.now()){
 check(bundle?.chunks instanceof Map,"Invalid bundle");
 const body=await verifyManifest(bundle.wire,pin,now),chunks=[];
 for(const d of body.chunks){const value=bundle.chunks.get(d.hash);await verifyChunk(value,d);chunks.push([d.hash,value])}
 const wire=JSON.stringify({v:1,manifest:bundle.wire,chunks});
 check(enc.encode(wire).length<=MAX,"Storage cap");return wire;
}
export async function decodeBundle(wire,pin,now=Date.now()){
 check(typeof wire==="string"&&enc.encode(wire).length<=MAX,"Storage cap");
 const x=JSON.parse(wire);check(exact(x,["v","manifest","chunks"])&&x.v===1&&Array.isArray(x.chunks)&&x.chunks.length<=LIMITS.chunks,"Invalid stored DNA");
 const body=await verifyManifest(x.manifest,pin,now),chunks=new Map();
 for(const item of x.chunks){check(Array.isArray(item)&&item.length===2&&!chunks.has(item[0]),"Invalid stored chunk");chunks.set(item[0],item[1])}
 check(chunks.size===body.chunks.length,"Incomplete stored DNA");
 for(const d of body.chunks)await verifyChunk(chunks.get(d.hash),d);
 return {wire:x.manifest,chunks,pin:{genesis:pin.genesis,networkId:pin.networkId}};
}
export function openDNAStore(name="synapse-lab-dna-v1",factory=globalThis.indexedDB){
 check(factory&&typeof name==="string"&&name.length<=80,"IndexedDB unavailable");
 return new Promise((resolve,reject)=>{
  const request=factory.open(name,1);
  request.onupgradeneeded=()=>request.result.createObjectStore(STORE);
  request.onerror=()=>reject(request.error);
  request.onblocked=()=>{request.onsuccess=()=>request.result.close();reject(Error("DNA database blocked"))};
  request.onsuccess=()=>{const db=request.result;db.onversionchange=()=>db.close();resolve(db)};
 });
}
function transaction(db,mode,action){
 return new Promise((resolve,reject)=>{
  const tx=db.transaction(STORE,mode);let request;
  tx.oncomplete=()=>resolve(request?.result);
  tx.onabort=()=>reject(tx.error??Error("DNA storage aborted"));tx.onerror=()=>reject(tx.error??Error("DNA storage error"));
  try{request=action(tx.objectStore(STORE))}catch(e){tx.abort();reject(e)}
 });
}
export async function persistDNA(db,bundle,pin,{allow=()=>false,now=Date.now()}={}){
 check(allow()===true,"Storage consent required");
 const wire=await encodeBundle(bundle,pin,now);
 check(allow()===true,"Storage consent revoked");
 await transaction(db,"readwrite",s=>s.put(wire,KEY));
}
export async function restoreDNA(db,pin,now=Date.now()){
 const wire=await transaction(db,"readonly",s=>s.get(KEY));return wire===undefined?null:decodeBundle(wire,pin,now);
}
export async function removeDNA(db){await transaction(db,"readwrite",s=>s.delete(KEY))}
