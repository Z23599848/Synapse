// R2/R3 lab: portable public recovery data, not an executable artifact or rendezvous service.
import {check,exact,validId,verifyContact,CONTACT_LIMITS} from "../discovery/contacts.mjs";
import {encodeBundle,decodeBundle} from "../dna/storage.mjs";
import {createIdentity} from "../identity/identity.mjs";
import {PeerLab} from "../transport/session.mjs";
const enc=new TextEncoder();
export const RETURN_LIMITS=Object.freeze({wire:16384,contacts:1});
function requireConsent(allow){check(typeof allow==="function"&&allow()===true,"Explicit recovery consent required")}
function validateTrust(trust){
 check(exact(trust,["pin","bootstrapPeerId"])&&exact(trust.pin,["genesis","networkId"]),"Independent trust anchors required");
 validId(trust.pin.genesis);validId(trust.pin.networkId);validId(trust.bootstrapPeerId);
 return {pin:{...trust.pin},bootstrapPeerId:trust.bootstrapPeerId};
}
function recoveryClock(now,clock){
 check(typeof clock==="function","Invalid recovery clock");
 let last=-1;
 return ()=>{const at=now===undefined?clock():now;check(Number.isSafeInteger(at)&&at>=0&&at>=last,"Invalid or regressing recovery clock");last=at;return at};
}
function requireCurrent(c,manifest,allow,isRevoked,readTime){
 requireConsent(allow);
 check(typeof isRevoked==="function","Local revocation policy required");
 check(isRevoked(c.peerId)===false,"Bootstrap revoked or unknown");
 const at=readTime();
 check(c.issued<=at+CONTACT_LIMITS.clockSkew&&c.expires>at,"Expired bootstrap");
 if(manifest){check(manifest.issued<=at+5000,"Invalid DNA time");if(manifest.v===0)check(manifest.expires>at,"Expired DNA")}
}
async function checkedContact(wire,trust,readTime,allow,isRevoked){
 const c=await verifyContact(wire,readTime());
 check(c.body.peerId===trust.bootstrapPeerId,"Untrusted bootstrap peer");
 check(c.body.introduce,"Bootstrap consent withdrawn");
 requireCurrent(c.body,null,allow,isRevoked,readTime);
 return c;
}
// The caller keeps independently verified pins outside the imported file.
export async function exportRecovery(bundle,contactWire,trust,{allow=()=>false,now,clock=Date.now,isRevoked}={}){
 requireConsent(allow);const t=validateTrust(trust),readTime=recoveryClock(now,clock);
 check(bundle?.chunks instanceof Map,"Invalid bundle");
 const snapshot={wire:bundle.wire,chunks:new Map(bundle.chunks)};
 const c=await checkedContact(contactWire,t,readTime,allow,isRevoked);
 const dna=await encodeBundle(snapshot,t.pin,readTime());
 const wire=JSON.stringify({v:1,dna,contact:contactWire});
 check(enc.encode(wire).length<=RETURN_LIMITS.wire,"Recovery size limit");
 requireCurrent(c.body,JSON.parse(snapshot.wire).body,allow,isRevoked,readTime);
 return wire;
}
export async function importRecovery(wire,trust,{allow=()=>false,now,clock=Date.now,isRevoked}={}){
 requireConsent(allow);const t=validateTrust(trust),readTime=recoveryClock(now,clock);
 check(typeof wire==="string"&&wire.length<=RETURN_LIMITS.wire&&enc.encode(wire).length<=RETURN_LIMITS.wire,"Recovery size limit");
 const x=JSON.parse(wire);check(exact(x,["v","dna","contact"])&&x.v===1,"Invalid recovery format");
 const bundle=await decodeBundle(x.dna,t.pin,readTime());
 const c=await checkedContact(x.contact,t,readTime,allow,isRevoked);
 requireCurrent(c.body,JSON.parse(bundle.wire).body,allow,isRevoked,readTime);
 return {bundle,bootstrapPeerId:c.body.peerId,expires:c.body.expires,contactWire:c.wire};
}
// Fresh session only: the caller must manually exchange fresh signed SDP with a live peer.
// A contact is an identity hint, never an address, route or proof of reachability.
export async function prepareManualReturn(wire,trust,{allow=()=>false,isRevoked,now,clock=Date.now,pcFactory}={}){
 const readTime=recoveryClock(now,clock);
 const recovered=await importRecovery(wire,trust,{allow,isRevoked,clock:readTime});
 const identity=await createIdentity();
 const c=JSON.parse(recovered.contactWire).body,m=JSON.parse(recovered.bundle.wire).body;
 requireCurrent(c,m,allow,isRevoked,readTime);
 const peer=new PeerLab(identity,recovered.bootstrapPeerId,pcFactory?{pcFactory}:{});
 try{requireCurrent(c,m,allow,isRevoked,readTime)}catch(e){peer.close("Recovery authorization lost");throw e}
 return {identity,peer,bundle:recovered.bundle,requiresManualSignaling:true};
}
