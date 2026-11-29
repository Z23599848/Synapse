// P1-09e.1/.2 opt-in device authorization and bounded live-session monitor.
import {PeerLab,INBOUND_AUTH_LIMITS,OUTBOUND_AUTH_LIMITS} from "./session.mjs";
import {PersistentDeviceLedger} from "../identity/delegation.mjs";
import {decode64} from "../identity/identity.mjs";
const construction=Symbol("device-authorized peer");
function check(ok,message){if(!ok)throw Error(message)}
function pin(id){decode64(id,32);return id}
export const LIVE_AUTH_LIMITS=Object.freeze({minIntervalMs:250,maxIntervalMs:5000,minTimeoutMs:100,maxTimeoutMs:5000,defaultIntervalMs:1000,defaultTimeoutMs:2000});
function inboundDeviceConfig(value){
 if(value===null)return null;
 check(value&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).every(k=>k==="timeoutMs"),"Invalid inbound device authorization");
 const timeoutMs=value.timeoutMs??INBOUND_AUTH_LIMITS.defaultTimeoutMs;
 check(Number.isInteger(timeoutMs)&&timeoutMs>=INBOUND_AUTH_LIMITS.minTimeoutMs&&timeoutMs<=INBOUND_AUTH_LIMITS.maxTimeoutMs,"Invalid inbound device authorization timeout");
 return Object.freeze({timeoutMs});
}
function outboundDeviceConfig(value){
 if(value===null)return null;
 check(value&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).every(k=>k==="timeoutMs"),"Invalid outbound device authorization");
 const timeoutMs=value.timeoutMs??OUTBOUND_AUTH_LIMITS.defaultTimeoutMs;
 check(Number.isInteger(timeoutMs)&&timeoutMs>=OUTBOUND_AUTH_LIMITS.minTimeoutMs&&timeoutMs<=OUTBOUND_AUTH_LIMITS.maxTimeoutMs,"Invalid outbound device authorization timeout");
 return Object.freeze({timeoutMs});
}
function monitorConfig(value){
 if(value===null)return null;
 check(value&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).every(k=>["intervalMs","timeoutMs"].includes(k)),"Invalid live authorization monitor");
 const {intervalMs=LIVE_AUTH_LIMITS.defaultIntervalMs,timeoutMs=LIVE_AUTH_LIMITS.defaultTimeoutMs}=value;
 check(Number.isInteger(intervalMs)&&intervalMs>=LIVE_AUTH_LIMITS.minIntervalMs&&intervalMs<=LIVE_AUTH_LIMITS.maxIntervalMs,"Invalid live authorization interval");
 check(Number.isInteger(timeoutMs)&&timeoutMs>=LIVE_AUTH_LIMITS.minTimeoutMs&&timeoutMs<=LIVE_AUTH_LIMITS.maxTimeoutMs,"Invalid live authorization timeout");
 return Object.freeze({intervalMs,timeoutMs});
}
// The underlying IndexedDB operation cannot be cancelled by this deadline.
// A late completion is ignored and must never allocate or reopen a peer.
async function initialCheck(authorize,monitor){
 if(!monitor)return authorize();
 let timer;
 try{return await Promise.race([authorize(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("Device authorization timeout")),monitor.timeoutMs)})])}
 finally{clearTimeout(timer)}
}
class DeviceAuthorizedPeerLab extends PeerLab{
 #authorize;#local;#remote;#monitor;#tick=null;#deadline=null;#generation=0;
 constructor(identity,peerId,options,authorize,monitor,inbound,outbound,secret){
  check(secret===construction,"Use createDeviceAuthorizedPeer");
  super(identity,peerId,{...options,inboundAuthorization:inbound?{...inbound,check:async()=>{await authorize();return true}}:null,outboundAuthorization:outbound?{...outbound,check:async()=>{await authorize();return true}}:null});this.#authorize=authorize;this.#local=identity.peerId;this.#remote=peerId;this.#monitor=monitor;
  this.#schedule();
 }
 #schedule(){
  if(!this.#monitor||this.closed)return;
  this.#tick=setTimeout(()=>{this.#tick=null;this.#poll()},this.#monitor.intervalMs);
 }
 #poll(){
  if(this.closed||!this.#monitor)return;
  const generation=++this.#generation;
  this.#deadline=setTimeout(()=>{
   if(!this.closed&&generation===this.#generation)this.close("Device authorization monitor timeout");
  },this.#monitor.timeoutMs);
  // Schedule only after the previous periodic check completes. Explicit API checks
  // remain separate so their boundary semantics do not reuse an older monitor result.
  this.recheckDeviceAuthorization().then(()=>{
   if(this.closed||generation!==this.#generation)return;
   clearTimeout(this.#deadline);this.#deadline=null;this.#schedule();
  },()=>{
   if(!this.closed&&generation===this.#generation)this.close("Device authorization monitor denied");
  });
 }
 close(reason="Closed"){
  this.#generation++;clearTimeout(this.#tick);clearTimeout(this.#deadline);this.#tick=null;this.#deadline=null;
  super.close(reason);
 }
 async recheckDeviceAuthorization(){
  try{
   this.ensureLive();
   check(this.identity.peerId===this.#local&&this.peerId===this.#remote,"Device transport pin changed");
   const result=await this.#authorize();
   this.ensureLive();check(this.identity.peerId===this.#local&&this.peerId===this.#remote,"Device transport pin changed");
   return result;
  }catch(e){this.close("Device transport authorization denied");throw e}
 }
 async offer(){await this.recheckDeviceAuthorization();const w=await super.offer();await this.recheckDeviceAuthorization();return w}
 async answer(w){await this.recheckDeviceAuthorization();const response=await super.answer(w);await this.recheckDeviceAuthorization();return response}
 async accept(w){await this.recheckDeviceAuthorization();await super.accept(w);await this.recheckDeviceAuthorization()}
 async ping(){await this.recheckDeviceAuthorization();const elapsed=await super.ping();await this.recheckDeviceAuthorization();return elapsed}
}
// monitor=null keeps existing boundary-only behavior. Configuration is local, never wire-supplied.
export async function createDeviceAuthorizedPeer(identity,peerId,{rootPeerId,certificate,ledger,allow=()=>false,clock=Date.now,transport={},monitor=null,inbound=null,outbound=null}={}){
 const local=pin(identity.peerId),remote=pin(peerId),root=pin(rootPeerId),config=monitorConfig(monitor),inboundConfig=inboundDeviceConfig(inbound),outboundConfig=outboundDeviceConfig(outbound);
 check(local!==remote,"Pin other device fingerprint");
 check(ledger instanceof PersistentDeviceLedger,"Persistent device ledger required");
 check(typeof certificate==="string"&&typeof allow==="function"&&typeof clock==="function","Invalid device transport authorization");
 check(transport&&typeof transport==="object"&&!Array.isArray(transport),"Invalid transport options");
 check(!Object.hasOwn(transport,"inboundAuthorization")&&!Object.hasOwn(transport,"outboundAuthorization"),"Use explicit device frame authorization");
 const options={...transport};
 const authorize=async()=>{
  ledger.assertScope(root,local);
  const rec=await ledger.assertCurrent(certificate,{scope:"device-auth",clock,allow});
  ledger.assertScope(root,local);
  check(rec.body.root===root&&rec.body.device===remote&&rec.body.scope==="device-auth"&&!rec.withdrawn,"Device certificate does not match transport pin");
  return Object.freeze({root,local,peerId:remote,seq:rec.body.seq,certificateHash:rec.hash,expires:rec.body.expires});
 };
 await initialCheck(authorize,config);
 check(identity.peerId===local,"Device transport pin changed");
 return new DeviceAuthorizedPeerLab(identity,remote,options,authorize,config,inboundConfig,outboundConfig,construction);
}
