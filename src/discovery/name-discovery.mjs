// P1-09g.1: explicit direct root publication over an authenticated discovery link.
import {authenticatedPeerBinding} from "../transport/session.mjs";
import {PersistentNameTable,verifyNameRecord,NAME_LIMITS} from "../identity/names.mjs";
import {randomNonce} from "../identity/identity.mjs";
import {check,exact,validId} from "./contacts.mjs";
const enc=new TextEncoder();
function approved(policy,context){
 try{const value=policy(Object.freeze(context));if(value&&typeof value.then==="function")Promise.resolve(value).catch(()=>{});return value===true}catch{return false}
}
export class DirectNameDiscovery{
 #node;#network;#table;#send;#receive;#clock;#closed=false;
 constructor(node,networkId,{table,allowSend=()=>false,allowReceive=()=>false,clock=Date.now}={}){
  validId(networkId);check(!node.closed&&!node.nameDiscovery&&typeof allowSend==="function"&&typeof allowReceive==="function"&&typeof clock==="function","Invalid name discovery config");
  check(table instanceof PersistentNameTable,"Persistent name history required");table.assertScope(networkId,node.identity.peerId);
  this.#node=node;this.#network=networkId;this.#table=table;this.#send=allowSend;this.#receive=allowReceive;this.#clock=clock;node.nameDiscovery=this;
 }
 #allowed(peerId,state,direction){
  if(this.#closed||!this.#node.eligible(peerId,state))return false;
  const binding=authenticatedPeerBinding(state.link),local=this.#node.identity.peerId;
  if(!binding||binding.local!==local||binding.peerId!==peerId)return false;
  const root=direction==="send"?local:peerId;
  if(direction==="send"&&!this.#node.canDisclose("name",root,peerId))return false;
  return approved(direction==="send"?this.#send:this.#receive,{networkId:this.#network,rootPeerId:root,local,peerId,direction});
 }
 async publish(peerId,wire){
  const state=this.#node.live(peerId),allow=()=>this.#allowed(peerId,state,"send");
  check(allow(),"Name publication denied");
  const rec=await verifyNameRecord(wire,{networkId:this.#network,rootPeerId:this.#node.identity.peerId,allow,clock:this.#clock});
  check(allow(),"Name publication denied");this.#node.send(state,"NAME_ADVERTISE",randomNonce(),{record:wire});
  return rec; // enqueue only; no delivery acknowledgment
 }
 async receive(peerId,x,state){
  check(x.type==="NAME_ADVERTISE"&&exact(x.body,["record"])&&typeof x.body.record==="string"&&x.body.record.length<=NAME_LIMITS.wire&&enc.encode(x.body.record).length<=NAME_LIMITS.wire,"Invalid name advertisement");
  const allow=()=>this.#allowed(peerId,state,"receive");check(allow(),"Name reception denied");
  return this.#table.observe(x.body.record,{rootPeerId:peerId,allow});
 }
 close(){this.#closed=true}
}
