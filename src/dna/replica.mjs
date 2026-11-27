import {randomNonce} from "../identity/identity.mjs";
import {check,exact,validId} from "../discovery/contacts.mjs";
import {verifyManifest,verifyChunk} from "./manifest.mjs";
export class DNAReplica{
 constructor(node,{serve=false}={}){check(!node.dna&&typeof serve==="boolean","DNA already attached");this.node=node;this.serve=serve;this.bundle=null;this.pending=new Map();this.seen=new Map();this.closed=false;this.loading=false;node.dna=this}
 async install(bundle,pin,{allow=()=>true,maxBytes=6144}={}){
  check(!this.closed&&bundle.chunks instanceof Map,"Invalid bundle");const body=await verifyManifest(bundle.wire,pin),chunks=new Map();
  check(Number.isSafeInteger(maxBytes)&&maxBytes>0&&body.chunks.reduce((n,d)=>n+d.bytes,0)<=maxBytes,"DNA byte budget");
  for(const d of body.chunks){const data=bundle.chunks.get(d.hash);await verifyChunk(data,d);chunks.set(d.hash,data)}
  check(!this.closed&&allow()===true,"Replica closed or consent revoked");this.bundle={wire:bundle.wire,pin:{...pin},chunks};return pin.networkId;
 }
 request(peer,networkId,kind,hash=""){
  check(!this.closed&&this.pending.size<2,"DNA request budget");validId(networkId);const s=this.node.live(peer),id=randomNonce();
  return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{this.pending.delete(id);reject(Error("DNA timeout"))},5000);
   this.pending.set(id,{peer,networkId,kind,hash,resolve,reject,timer});
   try{this.node.send(s,"DNA_GET",id,{networkId,kind,hash})}catch(e){clearTimeout(timer);this.pending.delete(id);reject(e)}});
 }
 async replicate(peer,pin,{allow=()=>true,maxBytes=6144}={}){
  check(!this.closed&&!this.loading&&allow()===true,"DNA busy or consent revoked");this.loading=true;
  try{const wire=await this.request(peer,pin.networkId,"manifest"),body=await verifyManifest(wire,pin),chunks=new Map();
   check(Number.isSafeInteger(maxBytes)&&maxBytes>0&&body.chunks.reduce((n,d)=>n+d.bytes,0)<=maxBytes,"DNA byte budget");
   for(const d of body.chunks){check(allow()===true,"DNA consent revoked");const data=await this.request(peer,pin.networkId,"chunk",d.hash);await verifyChunk(data,d);chunks.set(d.hash,data)}
   return await this.install({wire,chunks},pin,{allow,maxBytes});
  }finally{this.loading=false}
 }
 async receive(peer,x){
  check(!this.closed,"DNA closed");const b=x.body;
  if(x.type==="DNA_RESULT"){
   check(exact(b,["networkId","kind","hash","ok","data"])&&typeof b.ok==="boolean"&&typeof b.data==="string","Invalid DNA response");const p=this.pending.get(x.id);
   check(p&&p.peer===peer&&p.networkId===b.networkId&&p.kind===b.kind&&p.hash===b.hash,"Unexpected DNA response");this.pending.delete(x.id);clearTimeout(p.timer);b.ok?p.resolve(b.data):p.reject(Error("DNA unavailable"));return;
  }
  check(x.type==="DNA_GET"&&exact(b,["networkId","kind","hash"])&&["manifest","chunk"].includes(b.kind),"Invalid DNA request");validId(b.networkId);if(b.kind==="manifest")check(b.hash==="","Unexpected hash");else validId(b.hash);
  let seen=this.seen.get(peer);if(!seen){seen=new Set();this.seen.set(peer,seen)}check(seen.size<32&&!seen.has(x.id),"DNA request limit");seen.add(x.id);
  let data=null;if(this.serve&&this.bundle?.pin.networkId===b.networkId){try{await verifyManifest(this.bundle.wire,this.bundle.pin);data=b.kind==="manifest"?this.bundle.wire:this.bundle.chunks.get(b.hash)??null}catch{}}
  if(!this.closed)this.node.send(this.node.live(peer),"DNA_RESULT",x.id,{networkId:b.networkId,kind:b.kind,hash:b.hash,ok:data!==null,data:data??""});
 }
 close(){if(this.closed)return;this.closed=true;for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(Error("DNA closed"))}this.pending.clear()}
}
