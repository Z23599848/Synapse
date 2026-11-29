// P1-09d: bounded, volatile, root-signed scoped name records; no routing or trust inference.
import {decode64,encode64,digest} from "./identity.mjs";
const enc=new TextEncoder(),ALG={name:"ECDSA",hash:"SHA-256"},CURVE={name:"ECDSA",namedCurve:"P-256"};
export const NAME_LIMITS=Object.freeze({min:3,max:24,wire:1024,roots:32,ttlMs:3600000,clockSkewMs:5000});
const FIELDS=["v","network","root","name","seq","issued","expires"];
function check(ok,msg){if(!ok)throw Error(msg)}
function exact(o,keys){return o&&typeof o==="object"&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k))}
function pin(x){decode64(x,32);return x}
function alias(x){check(typeof x==="string"&&x.length>=NAME_LIMITS.min&&x.length<=NAME_LIMITS.max&&/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(x),"Invalid canonical name");return x}
function consent(allow){check(typeof allow==="function","Explicit name consent required");const v=allow();if(v&&typeof v.then==="function")Promise.resolve(v).catch(()=>{});check(v===true,"Explicit name consent required")}
function clockReader(clock){check(typeof clock==="function","Invalid name clock");let last=-1;return()=>{const t=clock();check(Number.isSafeInteger(t)&&t>=0&&t>=last,"Invalid or regressing name clock");last=t;return t}}
function live(b,now,historical=false){
 check(Number.isSafeInteger(b.issued)&&b.issued>=0&&b.issued-now<=NAME_LIMITS.clockSkewMs,"Invalid name issuance time");
 if(b.name===""){check(b.expires===0,"Invalid name withdrawal");return}
 check(Number.isSafeInteger(b.expires)&&b.expires>b.issued&&b.expires-b.issued<=NAME_LIMITS.ttlMs&&(historical||b.expires>now),"Invalid name lifetime");
}
function validate(b,network,root,now,historical=false){
 check(exact(b,FIELDS)&&b.v===1,"Invalid name record fields");pin(b.network);pin(b.root);
 check(b.network===network&&b.root===root,"Unexpected name network or root");
 check(Number.isSafeInteger(b.seq)&&b.seq>=1,"Invalid name sequence");
 if(b.name!=="")alias(b.name);live(b,now,historical);
}
const signed=b=>enc.encode(JSON.stringify(["synapse/p1/scoped-name/v1",...FIELDS.map(k=>b[k])]));
async function verify(w,network,root,read,allow,historical=false){
 consent(allow);pin(network);pin(root);
 check(typeof w==="string"&&w.length<=NAME_LIMITS.wire&&enc.encode(w).length<=NAME_LIMITS.wire,"Name wire limit");
 const e=JSON.parse(w);check(exact(e,["body","rootSpki","signature"]),"Invalid name envelope");
 const b=e.body;validate(b,network,root,read(),historical);
 const raw=decode64(e.rootSpki,91);check(await digest(raw)===root,"Name root fingerprint mismatch");
 const key=await crypto.subtle.importKey("spki",raw,CURVE,true,["verify"]),data=signed(b);
 check(await crypto.subtle.verify(ALG,key,decode64(e.signature,64),data),"Invalid name signature");
 const hash=await digest(data);consent(allow);live(b,read(),historical);
 return Object.freeze({body:Object.freeze({...b}),hash});
}
export async function issueNameRecord(root,{networkId,name,seq,ttlMs,allow=()=>false,clock=Date.now}={}){
 const read=clockReader(clock);consent(allow);pin(networkId);pin(root.peerId);
 const withdrawn=name==="";
 const ttl=ttlMs===undefined?(withdrawn?0:NAME_LIMITS.ttlMs):ttlMs;
 check(Number.isSafeInteger(ttl)&&(withdrawn?ttl===0:ttl>=1&&ttl<=NAME_LIMITS.ttlMs),"Invalid name lifetime");
 const issued=read(),b={v:1,network:networkId,root:root.peerId,name,seq,issued,expires:withdrawn?0:issued+ttl};
 validate(b,networkId,root.peerId,read());consent(allow);
 const signature=encode64(await crypto.subtle.sign(ALG,root.privateKey,signed(b)));
 const w=JSON.stringify({body:b,rootSpki:root.spki,signature});
 await verify(w,networkId,root.peerId,read,allow);return w;
}
export async function verifyNameRecord(w,{networkId,rootPeerId,allow=()=>false,clock=Date.now}={}){
 return verify(w,networkId,rootPeerId,clockReader(clock),allow);
}
// Caller supplies independently selected root pins. A matching name never authorizes a connection.
export class ScopedNameTable{
 #network;#read;#allow;#rows=new Map();#closed=false;#limit;
 constructor({networkId,allow=()=>false,clock=Date.now,limit=NAME_LIMITS.roots}={}){
  this.#network=pin(networkId);this.#read=clockReader(clock);this.#allow=allow;
  check(Number.isInteger(limit)&&limit>=1&&limit<=NAME_LIMITS.roots,"Invalid name table limit");this.#limit=limit;
  this.#check();
 }
 #check(){check(!this.#closed,"Name table closed");consent(this.#allow);return this.#read()}
 async observe(w,{rootPeerId}={}){
  this.#check();const next=await verify(w,this.#network,rootPeerId,this.#read,this.#allow);
  const now=this.#check(),b=next.body;live(b,now);
  const old=this.#rows.get(rootPeerId);
  if(old){check(b.seq>=old.body.seq,"Stale name sequence");if(b.seq===old.body.seq){check(next.hash===old.hash,"Conflicting name sequence");return old}}
  else check(this.#rows.size<this.#limit,"Name table full");
  this.#rows.set(rootPeerId,next);return next;
 }
 resolve(name){
  alias(name);const now=this.#check(),roots=[];
  for(const {body:b} of this.#rows.values())if(b.name===name&&b.expires>now)roots.push(b.root);
  roots.sort();return Object.freeze({status:roots.length===0?"not-found":roots.length===1?"single-candidate":"ambiguous",roots:Object.freeze(roots)});
 }
 close(){this.#closed=true;this.#rows.clear()}
}

 // P1-09f: separate explicitly provisioned durable scope. Signed wire, not unsigned
 // name metadata, is authoritative. Optimistic compare-and-commit avoids holding an
 // IndexedDB transaction open across asynchronous signature verification.
const NAME_DB="synapse-lab-name-history-v1",NAME_STORE="scopes",persistentNameConstruction=Symbol("persistent names");
export const NAME_HISTORY_LIMITS=Object.freeze({roots:NAME_LIMITS.roots,retries:3});
function historyState(raw){
 check(exact(raw,["v","high","rows"])&&raw.v===1&&Number.isSafeInteger(raw.high)&&raw.high>=0&&Array.isArray(raw.rows)&&raw.rows.length<=NAME_LIMITS.roots,"Invalid or missing name history state");
 const roots=new Set();
 for(const row of raw.rows){
  check(Array.isArray(row)&&row.length===2&&typeof row[1]==="string"&&row[1].length<=NAME_LIMITS.wire&&enc.encode(row[1]).length<=NAME_LIMITS.wire,"Invalid name history row");
  pin(row[0]);check(!roots.has(row[0]),"Duplicate name history root");roots.add(row[0]);
 }
 return raw;
}
function historyTransaction(db,key,fn){
 return new Promise((resolve,reject)=>{
  let tx,failure,result;
  try{
   tx=db.transaction(NAME_STORE,"readwrite",{durability:"strict"});
   tx.oncomplete=()=>resolve(result);
   tx.onabort=()=>reject(failure??tx.error??Error("Name history aborted"));
   tx.onerror=()=>{failure??=tx.error??Error("Name history transaction failed")};
   check(tx.durability==="strict","Strict name history durability unavailable");
   const store=tx.objectStore(NAME_STORE),req=store.get(key);
   req.onsuccess=()=>{try{const out=fn(req.result);result=out.result;if(out.write!==undefined)store.put(out.write,key)}catch(e){failure=e;tx.abort()}};
  }catch(e){failure=e;if(tx){try{tx.abort()}catch{reject(e)}}else reject(e)}
 });
}
export class PersistentNameTable{
 #db;#key;#network;#allow;#clock;#closed=false;
 constructor(db,network,verifier,allow,clock,secret){
  check(secret===persistentNameConstruction,"Use openPersistentNameTable");
  this.#db=db;this.#network=network;this.#key=JSON.stringify([network,verifier]);this.#allow=allow;this.#clock=clock;
 }
 #check(){check(!this.#closed,"Name history closed");consent(this.#allow)}
 assertScope(network,verifier){this.#check();check(this.#key===JSON.stringify([network,verifier]),"Name history scope mismatch")}
 async #apply(operation,w,rootPeerId,operationAllow=()=>true){
  const permitted=()=>{this.#check();consent(operationAllow);return true};
  permitted();const read=clockReader(this.#clock);
  const incoming=w===undefined?null:await verify(w,this.#network,rootPeerId,read,permitted);
  for(let attempt=0;attempt<NAME_HISTORY_LIMITS.retries;attempt++){
   const snapshot=await historyTransaction(this.#db,this.#key,raw=>{
    permitted();const state=historyState(raw);check(read()>=state.high,"Name history clock rollback");return {result:state};
   });
   const records=[];
   for(const [root,wire] of snapshot.rows)records.push(await verify(wire,this.#network,root,read,permitted,true));
   const outcome=await historyTransaction(this.#db,this.#key,raw=>{
    permitted();const state=historyState(raw),at=read();check(at>=state.high,"Name history clock rollback");
    if(JSON.stringify(state)!==JSON.stringify(snapshot))return {result:{retry:true}};
    const rows=state.rows.slice();
    if(incoming){
     const b=incoming.body;live(b,at);
     const i=rows.findIndex(row=>row[0]===b.root),old=records[i];
     if(old){
      check(b.seq>=old.body.seq,"Stale name sequence");
      if(b.seq===old.body.seq)check(incoming.hash===old.hash,"Conflicting name sequence");
      else rows[i]=[b.root,w];
     }else{check(rows.length<NAME_LIMITS.roots,"Name history full");rows.push([b.root,w])}
    }
    return {result:{retry:false,records},write:{v:1,high:at,rows}};
   });
   if(outcome.retry)continue;
   permitted();const at=read();
   if(incoming){live(incoming.body,at);return incoming}
   if(typeof operation==="object"&&operation!==null){
    const i=outcome.records.findIndex(({body:b})=>b.root===operation.root);
    if(i<0)return null;
    const b=outcome.records[i].body;
    return b.name===""||b.expires>at?snapshot.rows[i][1]:null;
   }
   const roots=outcome.records.filter(({body:b})=>b.name===operation&&b.expires>at).map(({body:b})=>b.root).sort();
   return Object.freeze({status:roots.length===0?"not-found":roots.length===1?"single-candidate":"ambiguous",roots:Object.freeze(roots)});
  }
  throw Error("Name history contention; retry explicitly");
 }
 observe(w,{rootPeerId,allow=()=>true}={}){check(typeof w==="string","Invalid name wire");return this.#apply(null,w,rootPeerId,allow)}
 resolve(name){alias(name);return this.#apply(name)}
 currentWire(rootPeerId,{allow=()=>true}={}){pin(rootPeerId);return this.#apply({root:rootPeerId},undefined,undefined,allow)}
 close(){this.#closed=true;this.#db.close()}
}
export async function openPersistentNameTable({networkId,verifierPeerId,provision=false,factory=globalThis.indexedDB,allow=()=>false,clock=Date.now}={}){
 consent(allow);const network=pin(networkId),verifier=pin(verifierPeerId),key=JSON.stringify([network,verifier]),read=clockReader(clock);
 check(factory&&typeof factory.open==="function"&&typeof provision==="boolean","Name history storage unavailable");
 const db=await new Promise((resolve,reject)=>{
  const req=factory.open(NAME_DB,1);let blocked=false,failure;
  req.onupgradeneeded=()=>{try{check(provision&&!blocked,"Name history not provisioned");consent(allow);req.result.createObjectStore(NAME_STORE)}catch(e){failure=e;req.transaction.abort()}};
  req.onerror=()=>reject(failure??req.error??Error("Name history open failed"));
  req.onblocked=()=>{blocked=true;reject(Error("Name history storage blocked"))};
  req.onsuccess=()=>{const db=req.result;if(blocked){db.close();return}if(db.version!==1||db.objectStoreNames.length!==1||!db.objectStoreNames.contains(NAME_STORE)){db.close();reject(Error("Invalid name history schema"));return}resolve(db)};
 });
 db.onversionchange=()=>db.close();
 try{
  await historyTransaction(db,key,raw=>{
   consent(allow);const at=read();
   if(provision){check(raw===undefined,"Name history already provisioned");return {write:{v:1,high:at,rows:[]}}}
   const state=historyState(raw);check(at>=state.high,"Name history clock rollback");return {write:{...state,high:at}};
  });
  consent(allow);return new PersistentNameTable(db,network,verifier,allow,clock,persistentNameConstruction);
 }catch(e){db.close();throw e}
}
