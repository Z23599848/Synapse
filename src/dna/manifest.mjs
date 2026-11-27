import {digest,encode64,decode64} from "../identity/identity.mjs";
import {check,exact,validId} from "../discovery/contacts.mjs";
const enc=new TextEncoder(),alg={name:"ECDSA",hash:"SHA-256"};
export const LIMITS=Object.freeze({chunks:8,chunkBytes:768,manifestBytes:1800,ttl:300000});
const bytes=b=>enc.encode(JSON.stringify(b.v===1?["synapse/dna/genesis/v1",b.v,b.genesis,b.issued,b.chunks.map(x=>[x.hash,x.bytes])]:["synapse/dna/genesis/v0",b.v,b.genesis,b.issued,b.expires,b.chunks.map(x=>[x.hash,x.bytes])]));
function validate(b,now){
 check((b?.v===0&&exact(b,["v","genesis","issued","expires","chunks"]))||(b?.v===1&&exact(b,["v","genesis","issued","chunks"])),"Invalid DNA manifest");validId(b.genesis);
 check(Number.isSafeInteger(b.issued)&&Number.isFinite(now)&&b.issued<=now+5000,"Invalid DNA time");
 if(b.v===0)check(Number.isSafeInteger(b.expires)&&b.expires>now&&b.expires>b.issued&&b.expires-b.issued<=LIMITS.ttl,"Expired or invalid DNA");
 check(Array.isArray(b.chunks)&&b.chunks.length>=1&&b.chunks.length<=LIMITS.chunks,"Chunk count");
 const seen=new Set();for(const c of b.chunks){check(exact(c,["hash","bytes"])&&Number.isInteger(c.bytes)&&c.bytes>0&&c.bytes<=LIMITS.chunkBytes,"Invalid descriptor");validId(c.hash);check(!seen.has(c.hash),"Duplicate chunk");seen.add(c.hash)}
}
export function encodeChunk(a){check(a instanceof Uint8Array&&a.length>0&&a.length<=LIMITS.chunkBytes,"Chunk cap");return btoa(String.fromCharCode(...a))}
export function decodeChunk(s){check(typeof s==="string"&&s.length<=1024&&s.length%4===0&&/^[A-Za-z0-9+/]+={0,2}$/.test(s),"Invalid chunk");const a=Uint8Array.from(atob(s),x=>x.charCodeAt(0));check(encodeChunk(a)===s,"Noncanonical chunk");return a}
export const createDNA=(identity,inputs,now=Date.now())=>create(identity,inputs,now,0);
export const createPersistentDNA=(identity,inputs,now=Date.now())=>create(identity,inputs,now,1);
async function create(identity,inputs,now,v){
 check(Array.isArray(inputs)&&inputs.length>=1&&inputs.length<=LIMITS.chunks,"Chunk count");
 const chunks=new Map(),descriptors=[];
 for(const input of inputs){const data=encodeChunk(input),hash=await digest(decodeChunk(data));check(!chunks.has(hash),"Duplicate chunk");chunks.set(hash,data);descriptors.push({hash,bytes:input.length})}
 const body=v===1?{v,genesis:identity.peerId,issued:now,chunks:descriptors}:{v,genesis:identity.peerId,issued:now,expires:now+LIMITS.ttl,chunks:descriptors};validate(body,now);
 const networkId=await digest(bytes(body)),signature=encode64(await crypto.subtle.sign(alg,identity.privateKey,bytes(body)));
 return {networkId,wire:JSON.stringify({body,spki:identity.spki,signature}),chunks};
}
export async function verifyManifest(wire,pin,now=Date.now()){
 check(typeof wire==="string"&&enc.encode(wire).length<=LIMITS.manifestBytes,"Manifest size");check(pin&&typeof pin==="object","Trusted pin required");validId(pin.genesis);validId(pin.networkId);
 const x=JSON.parse(wire);check(exact(x,["body","spki","signature"]),"Invalid envelope");validate(x.body,now);check(x.body.genesis===pin.genesis,"Wrong genesis");
 const spki=decode64(x.spki,91);check(await digest(spki)===pin.genesis,"Genesis key mismatch");const b=bytes(x.body);check(await digest(b)===pin.networkId,"Wrong network DNA");
 const key=await crypto.subtle.importKey("spki",spki,{name:"ECDSA",namedCurve:"P-256"},false,["verify"]);check(await crypto.subtle.verify(alg,key,decode64(x.signature,64),b),"Invalid DNA signature");return x.body;
}
export async function verifyChunk(data,d){const a=decodeChunk(data);check(a.length===d.bytes&&await digest(a)===d.hash,"Corrupt DNA chunk");return a}
