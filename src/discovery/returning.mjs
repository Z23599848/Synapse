// R2/R3 lab: portable public recovery data, not an executable artifact or rendezvous service.
import {check,exact,validId,verifyContact} from "../discovery/contacts.mjs";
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
async function checkedContact(wire,trust,now,isRevoked){
 check(typeof isRevoked==="function","Local revocation policy required");
 const c=await verifyContact(wire,now);
 check(c.body.peerId===trust.bootstrapPeerId,"Untrusted bootstrap peer");
 check(c.body.introduce,"Bootstrap consent withdrawn");
 check(isRevoked(c.body.peerId)===false,"Bootstrap revoked or unknown");
 return c;
}
// The caller keeps independently verified pins outside the imported file.
export async function exportRecovery(bundle,contactWire,trust,{allow=()=>false,now=Date.now(),isRevoked}={}){
 requireConsent(allow);const t=validateTrust(trust);
 await checkedContact(contactWire,t,now,isRevoked);
 const dna=await encodeBundle(bundle,t.pin,now);
 const wire=JSON.stringify({v:1,dna,contact:contactWire});
 check(enc.encode(wire).length<=RETURN_LIMITS.wire,"Recovery size limit");
 requireConsent(allow);return wire;
}
export async function importRecovery(wire,trust,{allow=()=>false,now=Date.now(),isRevoked}={}){
 requireConsent(allow);const t=validateTrust(trust);
 check(typeof wire==="string"&&wire.length<=RETURN_LIMITS.wire&&enc.encode(wire).length<=RETURN_LIMITS.wire,"Recovery size limit");
 const x=JSON.parse(wire);check(exact(x,["v","dna","contact"])&&x.v===1,"Invalid recovery format");
 const bundle=await decodeBundle(x.dna,t.pin,now);
 const c=await checkedContact(x.contact,t,now,isRevoked);
 requireConsent(allow);
 return {bundle,bootstrapPeerId:c.body.peerId,expires:c.body.expires,contactWire:c.wire};
}
// Fresh session only: the caller must manually exchange fresh signed SDP with a live peer.
// A contact is an identity hint, never an address, route or proof of reachability.
export async function prepareManualReturn(wire,trust,{allow=()=>false,isRevoked,now=Date.now(),pcFactory}={}){
 const recovered=await importRecovery(wire,trust,{allow,isRevoked,now});
 const identity=await createIdentity();
 requireConsent(allow);
 check(isRevoked(recovered.bootstrapPeerId)===false,"Bootstrap revoked or unknown");
 check(recovered.expires>now,"Expired bootstrap");
 const peer=new PeerLab(identity,recovered.bootstrapPeerId,pcFactory?{pcFactory}:{});
 return {identity,peer,bundle:recovered.bundle,requiresManualSignaling:true};
}
