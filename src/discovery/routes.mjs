// Signed public route hints only; never contains mailbox capabilities or grants trust.
import {digest,encode64,decode64} from "../identity/identity.mjs";
import {check,exact,validId} from "./contacts.mjs";
const enc=new TextEncoder(),alg={name:"ECDSA",hash:"SHA-256"};
export const ROUTE_RECORD_LIMITS=Object.freeze({ttl:60000,wire:1400,endpoints:2,cache:32});
const fields=["v","networkId","peerId","seq","issued","expires","endpoints"];
function endpoint(value){
 check(typeof value==="string"&&value.length<=200,"Invalid route endpoint");
 const u=new URL(value);check((u.protocol==="https:"||(u.protocol==="http:"&&u.hostname==="127.0.0.1"))&&!u.username&&!u.password&&!u.search&&!u.hash&&u.pathname==="/mailbox"&&u.href===value,"Invalid route endpoint");return value;
}
const canonical=b=>enc.encode(JSON.stringify(["synapse/p1/route/v1",...fields.map(k=>b[k])]));
function validate(b,networkId,now){
 check(exact(b,fields)&&b.v===1,"Invalid route fields");validId(b.networkId);validId(b.peerId);check(b.networkId===networkId,"Wrong route network");
 check(Number.isSafeInteger(b.seq)&&b.seq>=1&&Number.isSafeInteger(b.issued)&&Number.isSafeInteger(b.expires)&&Number.isFinite(now)&&b.issued<=now+5000&&b.expires>now&&b.expires>b.issued&&b.expires-b.issued<=ROUTE_RECORD_LIMITS.ttl,"Expired or invalid route lifetime");
 check(Array.isArray(b.endpoints)&&b.endpoints.length<=ROUTE_RECORD_LIMITS.endpoints,"Route endpoint budget");b.endpoints.forEach(endpoint);check(new Set(b.endpoints).size===b.endpoints.length,"Duplicate endpoint");
}
export async function signRoute(identity,{networkId,seq,endpoints,now=Date.now()}){
 const b={v:1,networkId,peerId:identity.peerId,seq,issued:now,expires:now+ROUTE_RECORD_LIMITS.ttl,endpoints:[...endpoints]};
 validate(b,networkId,now);const wire=JSON.stringify({body:b,spki:identity.spki,signature:encode64(await crypto.subtle.sign(alg,identity.privateKey,canonical(b)))});
 check(enc.encode(wire).length<=ROUTE_RECORD_LIMITS.wire,"Route wire cap");return wire;
}
export async function verifyRoute(wire,networkId,now=Date.now()){
 check(typeof wire==="string"&&wire.length<=ROUTE_RECORD_LIMITS.wire&&enc.encode(wire).length<=ROUTE_RECORD_LIMITS.wire,"Route wire cap");
 const x=JSON.parse(wire);check(exact(x,["body","spki","signature"]),"Invalid route envelope");validate(x.body,networkId,now);
 const spki=decode64(x.spki,91);check(await digest(spki)===x.body.peerId,"Route key mismatch");const key=await crypto.subtle.importKey("spki",spki,{name:"ECDSA",namedCurve:"P-256"},false,["verify"]);
 check(await crypto.subtle.verify(alg,key,decode64(x.signature,64),canonical(x.body)),"Invalid route signature");
 return {wire,body:Object.freeze({...x.body,endpoints:Object.freeze([...x.body.endpoints])}),hash:await digest(canonical(x.body))};
}
export class RouteCache{
 #records=new Map();
 constructor(networkId){validId(networkId);this.networkId=networkId}
 async ingest(wire,now=Date.now()){
  const rec=await verifyRoute(wire,this.networkId,now),id=rec.body.peerId,old=this.#records.get(id);
  if(old){check(rec.body.seq>=old.body.seq,"Stale route sequence");if(rec.body.seq===old.body.seq){check(rec.hash===old.hash,"Conflicting route sequence");return old}}
  check(old||this.#records.size<ROUTE_RECORD_LIMITS.cache,"Route cache full");this.#records.set(id,rec);return rec;
 }
 get(id,now=Date.now()){const r=this.#records.get(id);return r&&r.body.expires>now&&r.body.endpoints.length?r:null}
}
