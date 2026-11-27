// Lab contact records: self-signature establishes key ownership, not external trust.
import {digest,encode64,decode64} from "../identity/identity.mjs";
const enc=new TextEncoder(),subtle=()=>crypto.subtle;
const algo={name:"ECDSA",hash:"SHA-256"};
const fields=["v","peerId","seq","issued","expires","introduce","capabilities"];
export const CONTACT_LIMITS=Object.freeze({ttl:60000,cache:32,wire:1024,response:16,clockSkew:5000});
export function exact(o,keys){return o!==null&&typeof o==="object"&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k))}
export function check(ok,msg){if(!ok)throw Error(msg)}
export function validId(id){decode64(id,32);return id}
function bodyBytes(b){return enc.encode(JSON.stringify(["synapse/p1/contact/v0",...fields.map(k=>b[k])]))}
function validate(b,now){
  check(exact(b,fields)&&b.v===0,"Invalid contact fields");
  validId(b.peerId);
  check(Number.isSafeInteger(b.seq)&&b.seq>=1&&Number.isSafeInteger(b.issued)&&Number.isSafeInteger(b.expires)&&Number.isFinite(now),"Invalid contact sequence/time");
  check(b.issued<=now+CONTACT_LIMITS.clockSkew&&b.expires>now&&b.expires>b.issued&&b.expires-b.issued<=CONTACT_LIMITS.ttl,"Expired or invalid contact lifetime");
  check(typeof b.introduce==="boolean"&&Array.isArray(b.capabilities)&&b.capabilities.length<=1&&b.capabilities.every(x=>x==="lab-webrtc"),"Invalid contact capabilities");
}
export async function signContact(identity,{seq,introduce,now=Date.now()}){
  const b={v:0,peerId:identity.peerId,seq,issued:now,expires:now+CONTACT_LIMITS.ttl,introduce,capabilities:["lab-webrtc"]};
  validate(b,now);
  return JSON.stringify({body:b,spki:identity.spki,signature:encode64(await subtle().sign(algo,identity.privateKey,bodyBytes(b)))});
}
export async function verifyContact(wire,now=Date.now()){
  check(typeof wire==="string"&&enc.encode(wire).length<=CONTACT_LIMITS.wire,"Contact size limit");
  const x=JSON.parse(wire);check(exact(x,["body","spki","signature"]),"Invalid contact envelope");validate(x.body,now);
  const spki=decode64(x.spki,91);check(await digest(spki)===x.body.peerId,"Contact key mismatch");
  const key=await subtle().importKey("spki",spki,{name:"ECDSA",namedCurve:"P-256"},false,["verify"]);
  check(await subtle().verify(algo,key,decode64(x.signature,64),bodyBytes(x.body)),"Invalid contact signature");
  return {wire,body:Object.freeze({...x.body,capabilities:Object.freeze([...x.body.capabilities])}),hash:await digest(bodyBytes(x.body))};
}
export class ContactCache {
  #records=new Map();
  constructor(){this.limit=CONTACT_LIMITS.cache}
  async ingest(wire,now=Date.now()){
    const rec=await verifyContact(wire,now),id=rec.body.peerId,old=this.#records.get(id);
    // Keep sequence high-water marks for the ephemeral process lifetime; never silently evict.
    if(old){check(rec.body.seq>=old.body.seq,"Stale contact sequence");if(rec.body.seq===old.body.seq){check(rec.hash===old.hash,"Conflicting contact sequence");return old}}
    check(old||this.#records.size<this.limit,"Contact cache full");
    this.#records.set(id,rec);return rec;
  }
  get(id,now=Date.now()){const r=this.#records.get(id);return r&&r.body.expires>now&&r.body.introduce?r:null}
  active(now=Date.now()){return [...this.#records.values()].filter(r=>r.body.expires>now&&r.body.introduce)}
}
