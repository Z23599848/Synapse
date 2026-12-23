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
 check(Array.isArray(endpoints)&&endpoints.length<=ROUTE_RECORD_LIMITS.endpoints,"Route endpoint budget"); const b={v:1,networkId,peerId:identity.peerId,seq,issued:now,expires:now+ROUTE_RECORD_LIMITS.ttl,endpoints:[...endpoints]};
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
 constructor(networkId,{ledger}={}){validId(networkId);if(ledger!==undefined){check(ledger instanceof PersistentRouteGuard,"Invalid persistent route guard");ledger.assertNetwork(networkId)}this.networkId=networkId;this.ledger=ledger}
 async ingest(wire,now){
  const rec=await (this.ledger?this.ledger.observe(wire,{now}):verifyRoute(wire,this.networkId,now)),id=rec.body.peerId,old=this.#records.get(id);
  if(old){check(rec.body.seq>=old.body.seq,"Stale route sequence");if(rec.body.seq===old.body.seq){check(rec.hash===old.hash,"Conflicting route sequence");return old}}
  check(old||this.#records.size<ROUTE_RECORD_LIMITS.cache,"Route cache full");this.#records.set(id,rec);return rec;
 }
 get(id,now=Date.now()){const r=this.#records.get(id);return r&&r.body.expires>now&&r.body.endpoints.length?r:null}
}

const DB="synapse-lab-route-history-v1",STORE="scopes",construction=Symbol("route guard");
function scopeKey(networkId,principal){validId(networkId);validId(principal);return JSON.stringify([networkId,principal])}
function validState(x){
 check(exact(x,["v","high","rows"])&&x.v===1&&Number.isSafeInteger(x.high)&&x.high>=0&&Array.isArray(x.rows)&&x.rows.length<=ROUTE_RECORD_LIMITS.cache,"Invalid or missing persistent route state");
 const seen=new Set();
 for(const row of x.rows){
  check(Array.isArray(row)&&row.length===4,"Invalid persistent route row");
  validId(row[0]);validId(row[2]);
  check(Number.isSafeInteger(row[1])&&row[1]>=1&&typeof row[3]==="boolean"&&!seen.has(row[0]),"Invalid persistent route row");seen.add(row[0]);
 }
 return x;
}
function transaction(db,key,update){
 return new Promise((resolve,reject)=>{
  let tx,error;
  try{tx=db.transaction(STORE,"readwrite",{durability:"strict"})}catch(e){reject(e);return}
  tx.oncomplete=()=>resolve();tx.onabort=()=>reject(error??tx.error??Error("Route storage aborted"));
  tx.onerror=()=>{error??=tx.error??Error("Route storage error")};
  const store=tx.objectStore(STORE),req=store.get(key);
  req.onsuccess=()=>{try{const next=update(req.result);if(next!==undefined)store.put(next,key)}catch(e){error=e;tx.abort()}};
 });
}
export class PersistentRouteGuard{
 #db;#network;#principal;#key;#closed=false;
 constructor(db,networkId,principal,secret){check(secret===construction,"Use openPersistentRoutes");this.#db=db;this.#network=networkId;this.#principal=principal;this.#key=scopeKey(networkId,principal)}
 assertNetwork(networkId){check(!this.#closed&&networkId===this.#network,"Persistent route scope mismatch or closed")}
 assertScope(networkId,principal){this.assertNetwork(networkId);check(principal===this.#principal,"Persistent route scope mismatch")}
 async #apply(wire,{now,clock=Date.now}={},currentOnly=false){
  check(!this.#closed&&typeof clock==="function","Persistent route guard closed or invalid clock");
  const readTime=now===undefined?clock:()=>now;
  const rec=await verifyRoute(wire,this.#network,readTime()),b=rec.body;
  await transaction(this.#db,this.#key,raw=>{
   const state=validState(raw),at=readTime();
   check(Number.isSafeInteger(at)&&at>=state.high,"Route clock rollback");
   check(b.expires>at,"Expired route");
   const rows=state.rows.slice(),i=rows.findIndex(x=>x[0]===b.peerId),old=rows[i];
   if(old){
    check(b.seq>=old[1],"Stale route sequence");
    if(b.seq===old[1])check(rec.hash===old[2]&&(!b.endpoints.length)===old[3],"Conflicting route sequence");
   }
   if(currentOnly)check(old&&b.seq===old[1]&&b.endpoints.length>0&&!old[3],"Route not current or withdrawn");
   else if(!old||b.seq>old[1]){
    const row=[b.peerId,b.seq,rec.hash,!b.endpoints.length];
    if(old)rows[i]=row;else{check(rows.length<ROUTE_RECORD_LIMITS.cache,"Persistent route store full");rows.push(row)}
   }
   return {v:1,high:at,rows};
  });
  check(!this.#closed&&b.expires>readTime(),"Expired route or guard closed");
  return rec;
 }
 observe(wire,options){return this.#apply(wire,options)}
 assertCurrent(wire,options){return this.#apply(wire,options,true)}
 close(){this.#closed=true;this.#db.close()}
}
export async function openPersistentRoutes({networkId,principal,provision=false,factory=globalThis.indexedDB}={}){
 const key=scopeKey(networkId,principal);check(factory&&typeof provision==="boolean","Persistent route storage unavailable");
 const db=await new Promise((resolve,reject)=>{
  const req=factory.open(DB,1);let blocked=false;
  req.onupgradeneeded=()=>{if(!provision){req.transaction.abort();return}req.result.createObjectStore(STORE)};
  req.onerror=()=>reject(req.error??Error("Persistent route open failed"));
  req.onblocked=()=>{blocked=true;reject(Error("Persistent route storage blocked"))};
  req.onsuccess=()=>{if(blocked){req.result.close();return}resolve(req.result)};
 });
 db.onversionchange=()=>db.close();
 try{await transaction(db,key,raw=>{
  if(provision){check(raw===undefined,"Route scope already provisioned");return {v:1,high:0,rows:[]}}
  validState(raw);
 });return new PersistentRouteGuard(db,networkId,principal,construction)}
 catch(e){db.close();throw e}
}
