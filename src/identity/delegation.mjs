// P1-09b laboratory device authorization and proof of possession. No transport trust integration.
import {decode64,encode64,digest,randomNonce} from "./identity.mjs";
const enc=new TextEncoder(),ALG={name:"ECDSA",hash:"SHA-256"},CURVE={name:"ECDSA",namedCurve:"P-256"};
export const DEVICE_LIMITS=Object.freeze({certificateMs:3600000,challengeMs:15000,clockSkewMs:5000,certificateWire:1536,challengeWire:1024,proofWire:512});
const SCOPES=["device-auth","profile-sign"];
const CERT_FIELDS=["v","root","device","deviceSpki","scope","seq","issued","expires"];
const CHALLENGE_FIELDS=["v","root","device","scope","certificateHash","verifier","nonce","issued","expires"];
function check(ok,message){if(!ok)throw Error(message)}
function exact(o,fields){return o&&typeof o==="object"&&!Array.isArray(o)&&Object.keys(o).length===fields.length&&fields.every(k=>Object.hasOwn(o,k))}
function parse(wire,max){check(typeof wire==="string"&&wire.length<=max&&enc.encode(wire).length<=max,"Device wire limit");return JSON.parse(wire)}
function wire(o,max){const w=JSON.stringify(o);check(enc.encode(w).length<=max,"Device wire limit");return w}
function pin(x){decode64(x,32);return x}
function scope(x){check(SCOPES.includes(x),"Invalid device scope");return x}
function consent(allow){
 check(typeof allow==="function","Explicit device authorization consent required");
 const decision=allow();if(decision&&typeof decision.then==="function")Promise.resolve(decision).catch(()=>{});
 check(decision===true,"Explicit device authorization consent required");
}
function reader(clock){
 check(typeof clock==="function","Invalid device clock");let last=-1;
 return ()=>{const t=clock();check(Number.isSafeInteger(t)&&t>=0&&t>=last,"Invalid or regressing device clock");last=t;return t};
}
function lifetime(b,now,max){
 check(Number.isSafeInteger(b.issued)&&b.issued>=0&&Number.isSafeInteger(b.expires)&&b.expires>b.issued&&b.expires-b.issued<=max&&b.issued-now<=DEVICE_LIMITS.clockSkewMs&&b.expires>now,"Invalid device lifetime");
}
const bytes=(domain,fields,b)=>enc.encode(JSON.stringify([domain,...fields.map(k=>b[k])]));
const certBytes=b=>bytes("synapse/p1/device-authorization/v1",CERT_FIELDS,b);
const challengeBytes=b=>bytes("synapse/p1/device-proof/v1",CHALLENGE_FIELDS,b);
async function publicKey(spki,expected){
 const raw=decode64(spki,91);check(await digest(raw)===expected,"Device key fingerprint mismatch");
 return crypto.subtle.importKey("spki",raw,CURVE,true,["verify"]);
}
function current(c,read,allow){consent(allow);lifetime(c.body,read(),DEVICE_LIMITS.certificateMs)}
async function verifyCert(certWire,rootPeerId,requestedScope,read,allow){
 consent(allow);pin(rootPeerId);scope(requestedScope);
 const e=parse(certWire,DEVICE_LIMITS.certificateWire);check(exact(e,["body","rootSpki","signature"]),"Invalid device certificate");
 const b=e.body;check(exact(b,CERT_FIELDS)&&b.v===1,"Invalid device certificate fields");
 pin(b.root);pin(b.device);scope(b.scope);
 check(b.root===rootPeerId&&b.root!==b.device&&b.scope===requestedScope,"Unexpected root, device or scope");
 check(Number.isSafeInteger(b.seq)&&b.seq>=1,"Invalid device sequence");
 lifetime(b,read(),DEVICE_LIMITS.certificateMs);
 const rootKey=await publicKey(e.rootSpki,rootPeerId),deviceKey=await publicKey(b.deviceSpki,b.device);
 const data=certBytes(b);check(await crypto.subtle.verify(ALG,rootKey,decode64(e.signature,64),data),"Invalid device certificate signature");
 const result={body:Object.freeze({...b}),hash:await digest(data),deviceKey};
 current(result,read,allow);return Object.freeze(result);
}
export async function issueDeviceAuthorization(root,{deviceSpki,scope:requestedScope,seq=1,ttlMs=DEVICE_LIMITS.certificateMs,allow=()=>false,clock=Date.now}={}){
 const read=reader(clock);consent(allow);scope(requestedScope);pin(root.peerId);
 check(Number.isSafeInteger(seq)&&seq>=1&&Number.isSafeInteger(ttlMs)&&ttlMs>=1&&ttlMs<=DEVICE_LIMITS.certificateMs,"Invalid device sequence or lifetime");
 const issued=read(),device=await digest(decode64(deviceSpki,91));
 check(device!==root.peerId,"Root and device must be distinct");
 const b={v:1,root:root.peerId,device,deviceSpki,scope:requestedScope,seq,issued,expires:issued+ttlMs};
 lifetime(b,read(),DEVICE_LIMITS.certificateMs);consent(allow);
 const signature=encode64(await crypto.subtle.sign(ALG,root.privateKey,certBytes(b)));
 const result=wire({body:b,rootSpki:root.spki,signature},DEVICE_LIMITS.certificateWire);
 await verifyCert(result,root.peerId,requestedScope,read,allow);return result;
}
export async function verifyDeviceAuthorization(certWire,{rootPeerId,scope:requestedScope,allow=()=>false,clock=Date.now}={}){
 const c=await verifyCert(certWire,rootPeerId,requestedScope,reader(clock),allow);
 return Object.freeze({body:c.body,hash:c.hash});
}
function checkChallenge(b,c,verifierPeerId,now){
 check(exact(b,CHALLENGE_FIELDS)&&b.v===1,"Invalid device challenge");
 pin(b.verifier);pin(b.certificateHash);decode64(b.nonce,16);
 check(b.root===c.body.root&&b.device===c.body.device&&b.scope===c.body.scope&&b.certificateHash===c.hash&&b.verifier===verifierPeerId&&b.verifier!==b.device,"Unexpected device challenge binding");
 lifetime(b,now,DEVICE_LIMITS.challengeMs);check(b.expires<=c.body.expires,"Challenge exceeds certificate lifetime");
}
export async function prepareDeviceVerifier(certWire,{rootPeerId,scope:requestedScope,verifierPeerId,allow=()=>false,clock=Date.now}={}){
 pin(verifierPeerId);const read=reader(clock),c=await verifyCert(certWire,rootPeerId,requestedScope,read,allow);
 const issued=read(),b=Object.freeze({v:1,root:c.body.root,device:c.body.device,scope:c.body.scope,certificateHash:c.hash,verifier:verifierPeerId,nonce:randomNonce(),issued,expires:Math.min(issued+DEVICE_LIMITS.challengeMs,c.body.expires)});
 checkChallenge(b,c,verifierPeerId,issued);
 const data=challengeBytes(b),challengeHash=await digest(data),challenge=wire(b,DEVICE_LIMITS.challengeWire);
 current(c,read,allow);checkChallenge(b,c,verifierPeerId,read());let used=false;
 return Object.freeze({challenge,async verify(proofWire){
  check(!used,"Device challenge already used");used=true;
  current(c,read,allow);checkChallenge(b,c,verifierPeerId,read());
  const p=parse(proofWire,DEVICE_LIMITS.proofWire);check(exact(p,["v","challengeHash","signature"])&&p.v===1&&p.challengeHash===challengeHash,"Unexpected device proof binding");
  check(await crypto.subtle.verify(ALG,c.deviceKey,decode64(p.signature,64),data),"Invalid device proof signature");
  current(c,read,allow);checkChallenge(b,c,verifierPeerId,read());
  return Object.freeze({root:c.body.root,device:c.body.device,scope:c.body.scope,seq:c.body.seq,certificateHash:c.hash,expires:b.expires});
 }});
}
export async function proveDeviceAuthorization(device,certWire,challengeWire,{rootPeerId,scope:requestedScope,verifierPeerId,allow=()=>false,clock=Date.now}={}){
 pin(verifierPeerId);const read=reader(clock),c=await verifyCert(certWire,rootPeerId,requestedScope,read,allow);
 check(device.peerId===c.body.device&&device.spki===c.body.deviceSpki,"Wrong device identity");
 const b=parse(challengeWire,DEVICE_LIMITS.challengeWire);checkChallenge(b,c,verifierPeerId,read());consent(allow);
 const data=challengeBytes(b),signature=encode64(await crypto.subtle.sign(ALG,device.privateKey,data)),challengeHash=await digest(data);
 check(await crypto.subtle.verify(ALG,c.deviceKey,decode64(signature,64),data),"Invalid device keypair");
 current(c,read,allow);checkChallenge(b,c,verifierPeerId,read());
 return wire({v:1,challengeHash,signature},DEVICE_LIMITS.proofWire);
}
