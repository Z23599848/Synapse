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
export async function prepareDeviceVerifier(certWire,{rootPeerId,scope:requestedScope,verifierPeerId,allow=()=>false,clock=Date.now,ledger}={}){
 pin(verifierPeerId);const read=reader(clock),c=await verifyCert(certWire,rootPeerId,requestedScope,read,allow);
 if(ledger!==undefined){check(ledger instanceof PersistentDeviceLedger,"Invalid device ledger");ledger.assertScope(rootPeerId,verifierPeerId);await ledger.assertCurrent(certWire,{scope:requestedScope,clock:read,allow})}
 const issued=read(),b=Object.freeze({v:1,root:c.body.root,device:c.body.device,scope:c.body.scope,certificateHash:c.hash,verifier:verifierPeerId,nonce:randomNonce(),issued,expires:Math.min(issued+DEVICE_LIMITS.challengeMs,c.body.expires)});
 checkChallenge(b,c,verifierPeerId,issued);
 const data=challengeBytes(b),challengeHash=await digest(data),challenge=wire(b,DEVICE_LIMITS.challengeWire);
 if(ledger!==undefined)await ledger.assertCurrent(certWire,{scope:requestedScope,clock:read,allow});
 current(c,read,allow);checkChallenge(b,c,verifierPeerId,read());let used=false;
 return Object.freeze({challenge,async verify(proofWire){
  check(!used,"Device challenge already used");used=true;
  if(ledger!==undefined)await ledger.assertCurrent(certWire,{scope:requestedScope,clock:read,allow});
  current(c,read,allow);checkChallenge(b,c,verifierPeerId,read());
  const p=parse(proofWire,DEVICE_LIMITS.proofWire);check(exact(p,["v","challengeHash","signature"])&&p.v===1&&p.challengeHash===challengeHash,"Unexpected device proof binding");
  check(await crypto.subtle.verify(ALG,c.deviceKey,decode64(p.signature,64),data),"Invalid device proof signature");
  if(ledger!==undefined)await ledger.assertCurrent(certWire,{scope:requestedScope,clock:read,allow});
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

// P1-09c.1: root-signed, non-expiring withdrawal and bounded origin-local high-water state.
export const DEVICE_LEDGER_LIMITS=Object.freeze({rows:32,withdrawalWire:1024});
const WITHDRAW_FIELDS=["v","root","device","scope","seq","issued"];
const withdrawalBytes=b=>bytes("synapse/p1/device-withdrawal/v1",WITHDRAW_FIELDS,b);
function withdrawalTime(b,now){
 check(Number.isSafeInteger(b.issued)&&b.issued>=0&&b.issued-now<=DEVICE_LIMITS.clockSkewMs,"Invalid withdrawal time");
}
async function verifyWithdrawal(w,rootPeerId,requestedScope,read,allow){
 consent(allow);pin(rootPeerId);scope(requestedScope);
 const e=parse(w,DEVICE_LEDGER_LIMITS.withdrawalWire);
 check(exact(e,["body","rootSpki","signature"]),"Invalid device withdrawal");
 const b=e.body;check(exact(b,WITHDRAW_FIELDS)&&b.v===1,"Invalid withdrawal fields");
 pin(b.root);pin(b.device);scope(b.scope);
 check(b.root===rootPeerId&&b.device!==b.root&&b.scope===requestedScope,"Unexpected withdrawal root/device/scope");
 check(Number.isSafeInteger(b.seq)&&b.seq>=1,"Invalid withdrawal sequence");
 withdrawalTime(b,read());
 const key=await publicKey(e.rootSpki,rootPeerId),data=withdrawalBytes(b);
 check(await crypto.subtle.verify(ALG,key,decode64(e.signature,64),data),"Invalid withdrawal signature");
 const result=Object.freeze({body:Object.freeze({...b}),hash:await digest(data)});
 consent(allow);withdrawalTime(b,read());return result;
}
export async function issueDeviceWithdrawal(root,{devicePeerId,scope:requestedScope,seq,allow=()=>false,clock=Date.now}={}){
 const read=reader(clock);consent(allow);pin(root.peerId);pin(devicePeerId);scope(requestedScope);
 check(devicePeerId!==root.peerId&&Number.isSafeInteger(seq)&&seq>=1,"Invalid withdrawal device or sequence");
 const b={v:1,root:root.peerId,device:devicePeerId,scope:requestedScope,seq,issued:read()};
 const signature=encode64(await crypto.subtle.sign(ALG,root.privateKey,withdrawalBytes(b)));
 const result=wire({body:b,rootSpki:root.spki,signature},DEVICE_LEDGER_LIMITS.withdrawalWire);
 await verifyWithdrawal(result,root.peerId,requestedScope,read,allow);return result;
}
const LEDGER_DB="synapse-lab-device-ledger-v1",LEDGER_STORE="scopes",ledgerConstruction=Symbol("device ledger");
function ledgerKey(root,verifier){return JSON.stringify([pin(root),pin(verifier)])}
function ledgerState(x){
 check(exact(x,["v","high","rows"])&&x.v===1&&Number.isSafeInteger(x.high)&&x.high>=0&&Array.isArray(x.rows)&&x.rows.length<=DEVICE_LEDGER_LIMITS.rows,"Invalid or missing device ledger state");
 const seen=new Set();
 for(const row of x.rows){
  check(Array.isArray(row)&&row.length===5,"Invalid device ledger row");
  pin(row[0]);scope(row[1]);pin(row[3]);
  const key=JSON.stringify(row.slice(0,2));
  check(Number.isSafeInteger(row[2])&&row[2]>=1&&typeof row[4]==="boolean"&&!seen.has(key),"Invalid device ledger row");
  seen.add(key);
 }
 return x;
}
function ledgerTransaction(db,key,update){
 return new Promise((resolve,reject)=>{
  let tx,failure;
  try{
   tx=db.transaction(LEDGER_STORE,"readwrite",{durability:"strict"});
   tx.oncomplete=()=>resolve();
   tx.onabort=()=>reject(failure??tx.error??Error("Device ledger aborted"));
   tx.onerror=()=>{failure??=tx.error??Error("Device ledger transaction failed")};
   check(tx.durability==="strict","Strict device ledger durability unavailable");
   const store=tx.objectStore(LEDGER_STORE),req=store.get(key);
   req.onsuccess=()=>{try{const next=update(req.result);if(next!==undefined)store.put(next,key)}catch(e){failure=e;tx.abort()}};
  }catch(e){failure=e;if(tx){try{tx.abort()}catch{reject(e)}}else reject(e)}
 });
}
export class PersistentDeviceLedger{
 #db;#root;#verifier;#key;#closed=false;
 constructor(db,root,verifier,secret){
  check(secret===ledgerConstruction,"Use openPersistentDeviceLedger");
  this.#db=db;this.#root=root;this.#verifier=verifier;this.#key=ledgerKey(root,verifier);
 }
 assertScope(root,verifier){check(!this.#closed&&root===this.#root&&verifier===this.#verifier,"Device ledger scope mismatch or closed")}
 async #apply(w,{scope:requestedScope,clock=Date.now,allow=()=>false}={},withdrawn=false,currentOnly=false){
  this.assertScope(this.#root,this.#verifier);
  const read=reader(clock);
  const rec=await (withdrawn?verifyWithdrawal(w,this.#root,requestedScope,read,allow):verifyCert(w,this.#root,requestedScope,read,allow)),b=rec.body;
  const live=at=>withdrawn?withdrawalTime(b,at):lifetime(b,at,DEVICE_LIMITS.certificateMs);
  await ledgerTransaction(this.#db,this.#key,raw=>{
   this.assertScope(this.#root,this.#verifier);consent(allow);
   const state=ledgerState(raw),at=read();check(at>=state.high,"Device ledger clock rollback");live(at);
   const rows=state.rows.slice(),i=rows.findIndex(row=>row[0]===b.device&&row[1]===b.scope),old=rows[i];
   if(old){
    check(b.seq>=old[2],"Stale device sequence");
    if(b.seq===old[2])check(rec.hash===old[3]&&withdrawn===old[4],"Conflicting device sequence");
   }
   if(currentOnly)check(old&&old[2]===b.seq&&!old[4]&&!withdrawn,"Device authorization not current or withdrawn");
   else if(!old||b.seq>old[2]){
    const row=[b.device,b.scope,b.seq,rec.hash,withdrawn];
    if(old)rows[i]=row;else{check(rows.length<DEVICE_LEDGER_LIMITS.rows,"Device ledger full");rows.push(row)}
   }
   return {v:1,high:at,rows};
  });
  this.assertScope(this.#root,this.#verifier);consent(allow);live(read());
  return Object.freeze({body:b,hash:rec.hash,withdrawn});
 }
 // P1-09h.1: apply a locally atomic replacement using two independently
 // root-signed records. This is not a new signed rotation format or global revocation.
 async observeReplacement(withdrawalWire,certificateWire,{rootPeerId,verifierPeerId,oldDevicePeerId,replacementPeerId,scope:requestedScope,clock=Date.now,allow=()=>false}={}){
  this.assertScope(rootPeerId,verifierPeerId);consent(allow);scope(requestedScope);
  pin(oldDevicePeerId);pin(replacementPeerId);
  check(oldDevicePeerId!==replacementPeerId&&oldDevicePeerId!==rootPeerId&&replacementPeerId!==rootPeerId&&replacementPeerId!==verifierPeerId,"Invalid replacement device pins");
  const read=reader(clock);
  const withdrawn=await verifyWithdrawal(withdrawalWire,rootPeerId,requestedScope,read,allow);
  const replacement=await verifyCert(certificateWire,rootPeerId,requestedScope,read,allow);
  check(withdrawn.body.device===oldDevicePeerId&&replacement.body.device===replacementPeerId,"Replacement device pin mismatch");
  await ledgerTransaction(this.#db,this.#key,raw=>{
   this.assertScope(rootPeerId,verifierPeerId);consent(allow);
   const state=ledgerState(raw),at=read();check(at>=state.high,"Device ledger clock rollback");
   withdrawalTime(withdrawn.body,at);lifetime(replacement.body,at,DEVICE_LIMITS.certificateMs);
   const rows=state.rows.slice();
   const i=rows.findIndex(row=>row[0]===oldDevicePeerId&&row[1]===requestedScope);
   const j=rows.findIndex(row=>row[0]===replacementPeerId&&row[1]===requestedScope);
   const old=rows[i],next=rows[j];
   check(old,"Old device not observed");
   // Exact replay is idempotent only when both intended states are already present.
   if(old[4]){
    check(old[2]===withdrawn.body.seq&&old[3]===withdrawn.hash&&next&&!next[4]&&next[2]===replacement.body.seq&&next[3]===replacement.hash,"Replacement conflicts with current ledger state");
   }else{
    check(withdrawn.body.seq>old[2],"Replacement withdrawal sequence must advance");
    check(!next,"Replacement device already observed in scope");
    check(rows.length<DEVICE_LEDGER_LIMITS.rows,"Device ledger full");
    rows[i]=[oldDevicePeerId,requestedScope,withdrawn.body.seq,withdrawn.hash,true];
    rows.push([replacementPeerId,requestedScope,replacement.body.seq,replacement.hash,false]);
   }
   return {v:1,high:at,rows};
  });
  this.assertScope(rootPeerId,verifierPeerId);consent(allow);withdrawalTime(withdrawn.body,read());lifetime(replacement.body,read(),DEVICE_LIMITS.certificateMs);
  return Object.freeze({root:rootPeerId,verifier:verifierPeerId,scope:requestedScope,oldDevice:oldDevicePeerId,replacementDevice:replacementPeerId,withdrawalSeq:withdrawn.body.seq,authorizationSeq:replacement.body.seq,certificateHash:replacement.hash});
 }
 observeAuthorization(w,options){return this.#apply(w,options)}
 observeWithdrawal(w,options){return this.#apply(w,options,true)}
 assertCurrent(w,options){return this.#apply(w,options,false,true)}
 close(){this.#closed=true;this.#db.close()}
}
export async function openPersistentDeviceLedger({rootPeerId,verifierPeerId,provision=false,factory=globalThis.indexedDB,allow=()=>false}={}){
 consent(allow);const key=ledgerKey(rootPeerId,verifierPeerId);
 check(factory&&typeof factory.open==="function"&&typeof provision==="boolean","Device ledger storage unavailable");
 const db=await new Promise((resolve,reject)=>{
  const req=factory.open(LEDGER_DB,1);let blocked=false,failure;
  req.onupgradeneeded=()=>{try{check(provision&&!blocked,"Device ledger not provisioned");consent(allow);req.result.createObjectStore(LEDGER_STORE)}catch(e){failure=e;req.transaction.abort()}};
  req.onerror=()=>reject(failure??req.error??Error("Device ledger open failed"));
  req.onblocked=()=>{blocked=true;reject(Error("Device ledger storage blocked"))};
  req.onsuccess=()=>{const db=req.result;if(blocked){db.close();return}if(db.version!==1||db.objectStoreNames.length!==1||!db.objectStoreNames.contains(LEDGER_STORE)){db.close();reject(Error("Invalid device ledger schema"));return}resolve(db)};
 });
 db.onversionchange=()=>db.close();
 try{
  await ledgerTransaction(db,key,raw=>{
   consent(allow);
   if(provision){check(raw===undefined,"Device ledger already provisioned");return {v:1,high:0,rows:[]}}
   ledgerState(raw);
  });
  consent(allow);return new PersistentDeviceLedger(db,rootPeerId,verifierPeerId,ledgerConstruction);
 }catch(e){db.close();throw e}
}
