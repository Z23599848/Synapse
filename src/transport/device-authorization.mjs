// P1-09e.1 opt-in device-authorized signaling wrapper. No username-based trust.
import {PeerLab} from "./session.mjs";
import {PersistentDeviceLedger} from "../identity/delegation.mjs";
import {decode64} from "../identity/identity.mjs";
const construction=Symbol("device-authorized peer");
function check(ok,message){if(!ok)throw Error(message)}
function pin(id){decode64(id,32);return id}
class DeviceAuthorizedPeerLab extends PeerLab{
 #authorize;#local;#remote;
 constructor(identity,peerId,options,authorize,secret){
  check(secret===construction,"Use createDeviceAuthorizedPeer");
  super(identity,peerId,options);this.#authorize=authorize;this.#local=identity.peerId;this.#remote=peerId;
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
// Trust configuration is local and explicit: never accept pins or ledger from a remote name record.
export async function createDeviceAuthorizedPeer(identity,peerId,{rootPeerId,certificate,ledger,allow=()=>false,clock=Date.now,transport={}}={}){
 const local=pin(identity.peerId),remote=pin(peerId),root=pin(rootPeerId);
 check(local!==remote,"Pin other device fingerprint");
 check(ledger instanceof PersistentDeviceLedger,"Persistent device ledger required");
 check(typeof certificate==="string"&&typeof allow==="function"&&typeof clock==="function","Invalid device transport authorization");
 check(transport&&typeof transport==="object"&&!Array.isArray(transport),"Invalid transport options");
 const options={...transport};
 const authorize=async()=>{
  ledger.assertScope(root,local);
  const rec=await ledger.assertCurrent(certificate,{scope:"device-auth",clock,allow});
  ledger.assertScope(root,local);
  check(rec.body.root===root&&rec.body.device===remote&&rec.body.scope==="device-auth"&&!rec.withdrawn,"Device certificate does not match transport pin");
  return Object.freeze({root,local,peerId:remote,seq:rec.body.seq,certificateHash:rec.hash,expires:rec.body.expires});
 };
 await authorize();
 check(identity.peerId===local,"Device transport pin changed");
 return new DeviceAuthorizedPeerLab(identity,remote,options,authorize,construction);
}
