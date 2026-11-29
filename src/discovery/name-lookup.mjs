// P1-09g.2a: one-hop, explicitly pinned root lookup. No alias search or implicit trust.
import {authenticatedPeerBinding} from "../transport/session.mjs";
import {PersistentNameTable,verifyNameRecord,NAME_LIMITS} from "../identity/names.mjs";
import {randomNonce} from "../identity/identity.mjs";
import {check,exact,validId} from "./contacts.mjs";
export const NAME_LOOKUP_LIMITS=Object.freeze({pending:4,timeoutMs:5000});
const enc=new TextEncoder();
function approved(policy,context){
 try{const value=policy(Object.freeze(context));if(value&&typeof value.then==="function")Promise.resolve(value).catch(()=>{});return value===true}catch{return false}
}
export class PinnedNameLookup{
 #node;#network;#table;#query;#serve;#clock;#pending=new Map();#closed=false;
 constructor(node,networkId,{table,allowQuery=()=>false,allowServe=()=>false,clock=Date.now}={}){
  validId(networkId);check(!node.closed&&!node.nameLookup&&typeof allowQuery==="function"&&typeof allowServe==="function"&&typeof clock==="function","Invalid name lookup config");
  check(table instanceof PersistentNameTable,"Persistent name history required");table.assertScope(networkId,node.identity.peerId);
  this.#node=node;this.#network=networkId;this.#table=table;this.#query=allowQuery;this.#serve=allowServe;this.#clock=clock;node.nameLookup=this;
 }
 #bound(peerId,state){
  if(this.#closed||!this.#node.eligible(peerId,state))return false;
  const binding=authenticatedPeerBinding(state.link);
  return !!binding&&binding.local===this.#node.identity.peerId&&binding.peerId===peerId;
 }
 #allowed(peerId,state,rootPeerId,direction){
  if(!this.#bound(peerId,state))return false;
  if(direction==="serve"&&!this.#node.canDisclose("name",rootPeerId,peerId))return false;
  return approved(direction==="serve"?this.#serve:this.#query,{networkId:this.#network,local:this.#node.identity.peerId,peerId,rootPeerId,direction});
 }
 #root(root,peer){validId(root);check(root!==peer&&root!==this.#node.identity.peerId,"Lookup requires third-party root pin")}
 #finish(id,p,error,value){
  if(this.#pending.get(id)!==p)return;
  this.#pending.delete(id);clearTimeout(p.timer);
  if(error)p.reject(error);else p.resolve(value);
 }
 query(peerId,rootPeerId){
  this.#root(rootPeerId,peerId);const state=this.#node.live(peerId);
  check(this.#allowed(peerId,state,rootPeerId,"query"),"Name lookup denied");
  check(this.#pending.size<NAME_LOOKUP_LIMITS.pending,"Name lookup pending limit");
  const id=randomNonce();
  return new Promise((resolve,reject)=>{
   const p={peerId,rootPeerId,state,resolve,reject,processing:false,timer:null};
   p.timer=setTimeout(()=>this.#finish(id,p,Error("Name lookup timeout")),NAME_LOOKUP_LIMITS.timeoutMs);this.#pending.set(id,p);
   try{this.#node.send(state,"NAME_QUERY",id,{rootPeerId})}catch(e){this.#finish(id,p,e)}
  });
 }
 async receive(peerId,x,state){
  check(this.#bound(peerId,state),"Unauthenticated name lookup");
  if(x.type==="NAME_QUERY"){
   check(exact(x.body,["rootPeerId"]),"Invalid name query");
   const root=x.body.rootPeerId;this.#root(root,peerId);
   const allow=()=>this.#allowed(peerId,state,root,"serve");
   let record=null;
   if(allow()){
    record=await this.#table.currentWire(root,{allow});
    if(record!==null)await verifyNameRecord(record,{networkId:this.#network,rootPeerId:root,allow,clock:this.#clock});
   }
   check(this.#bound(peerId,state),"Name lookup link changed");
   if(!allow())record=null;
   this.#node.send(state,"NAME_RESPONSE",x.id,{record});return;
  }
  const p=this.#pending.get(x.id);
  check(x.type==="NAME_RESPONSE"&&p&&p.peerId===peerId&&p.state===state&&!p.processing,"Unexpected name response");
  p.processing=true;
  const allow=()=>this.#pending.get(x.id)===p&&this.#allowed(peerId,state,p.rootPeerId,"query");
  try{
   check(exact(x.body,["record"])&&(x.body.record===null||typeof x.body.record==="string"&&x.body.record.length<=NAME_LIMITS.wire&&enc.encode(x.body.record).length<=NAME_LIMITS.wire),"Invalid name response");
   check(allow(),"Name lookup denied");
   const record=x.body.record;
   if(record===null){this.#finish(x.id,p,null,Object.freeze({status:"unavailable"}));return}
   const observed=await this.#table.observe(record,{rootPeerId:p.rootPeerId,allow});
   check(allow(),"Name lookup denied");
   this.#finish(x.id,p,null,Object.freeze({status:observed.body.name===""?"withdrawn":"observed",rootPeerId:p.rootPeerId}));
  }catch(e){this.#finish(x.id,p,e);throw e}
 }
 detach(peerId){for(const [id,p] of this.#pending)if(p.peerId===peerId)this.#finish(id,p,Error("Name lookup disconnected"))}
 close(){this.#closed=true;for(const [id,p] of this.#pending)this.#finish(id,p,Error("Name lookup closed"))}
}
