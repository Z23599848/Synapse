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
function live(b,now){
 check(Number.isSafeInteger(b.issued)&&b.issued>=0&&b.issued-now<=NAME_LIMITS.clockSkewMs,"Invalid name issuance time");
 if(b.name===""){check(b.expires===0,"Invalid name withdrawal");return}
 check(Number.isSafeInteger(b.expires)&&b.expires>b.issued&&b.expires-b.issued<=NAME_LIMITS.ttlMs&&b.expires>now,"Invalid name lifetime");
}
function validate(b,network,root,now){
 check(exact(b,FIELDS)&&b.v===1,"Invalid name record fields");pin(b.network);pin(b.root);
 check(b.network===network&&b.root===root,"Unexpected name network or root");
 check(Number.isSafeInteger(b.seq)&&b.seq>=1,"Invalid name sequence");
 if(b.name!=="")alias(b.name);live(b,now);
}
const signed=b=>enc.encode(JSON.stringify(["synapse/p1/scoped-name/v1",...FIELDS.map(k=>b[k])]));
async function verify(w,network,root,read,allow){
 consent(allow);pin(network);pin(root);
 check(typeof w==="string"&&w.length<=NAME_LIMITS.wire&&enc.encode(w).length<=NAME_LIMITS.wire,"Name wire limit");
 const e=JSON.parse(w);check(exact(e,["body","rootSpki","signature"]),"Invalid name envelope");
 const b=e.body;validate(b,network,root,read());
 const raw=decode64(e.rootSpki,91);check(await digest(raw)===root,"Name root fingerprint mismatch");
 const key=await crypto.subtle.importKey("spki",raw,CURVE,true,["verify"]),data=signed(b);
 check(await crypto.subtle.verify(ALG,key,decode64(e.signature,64),data),"Invalid name signature");
 const hash=await digest(data);consent(allow);live(b,read());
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
