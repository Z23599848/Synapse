// P1-09a: opt-in, same-origin local identity persistence. No export/migration/recovery authority.
import {createIdentity,digest,encode64,decode64,randomNonce} from "./identity.mjs";
const DB="synapse-lab-identity-v1",STORE="identity",SLOT="local";
const ALG={name:"ECDSA",hash:"SHA-256"};
const enc=new TextEncoder();
function check(ok,message){if(!ok)throw Error(message)}
function consent(allow){check(typeof allow==="function"&&allow()===true,"Explicit identity persistence consent required")}
function keyShape(key,type,usage,extractable){
 check(key&&key.type===type&&key.extractable===extractable&&key.algorithm?.name==="ECDSA"&&key.algorithm.namedCurve==="P-256"&&key.usages?.length===1&&key.usages[0]===usage,"Invalid stored identity key");
}
async function validate(record,expectedPeerId){
 check(record&&typeof record==="object"&&!Array.isArray(record)&&Object.keys(record).length===5&&["v","peerId","spki","privateKey","publicKey"].every(k=>Object.hasOwn(record,k))&&record.v===1,"Invalid or missing stored identity");
 decode64(record.peerId,32);decode64(record.spki,91);
 check(record.peerId===expectedPeerId,"Stored identity fingerprint mismatch");
 keyShape(record.privateKey,"private","sign",false);keyShape(record.publicKey,"public","verify",true);
 const spki=new Uint8Array(await crypto.subtle.exportKey("spki",record.publicKey));
 check(encode64(spki)===record.spki&&await digest(spki)===expectedPeerId,"Stored identity public key mismatch");
 // Prove that the stored private key corresponds to the independently pinned public key.
 const challenge=enc.encode(JSON.stringify(["synapse/p1/local-identity-proof/v1",expectedPeerId,randomNonce()]));
 const signature=await crypto.subtle.sign(ALG,record.privateKey,challenge);
 check(await crypto.subtle.verify(ALG,record.publicKey,signature,challenge),"Stored identity keypair mismatch");
 return Object.freeze({peerId:record.peerId,spki:record.spki,privateKey:record.privateKey,publicKey:record.publicKey});
}
function openDB(factory,provision,allow){
 check(factory&&typeof factory.open==="function","Identity storage unavailable");
 return new Promise((resolve,reject)=>{
  const req=factory.open(DB,1);let blocked=false,failure;
  req.onupgradeneeded=()=>{
   try{check(provision&&!blocked,"Identity storage not provisioned");consent(allow);req.result.createObjectStore(STORE)}
   catch(e){failure=e;req.transaction.abort()}
  };
  req.onerror=()=>reject(failure??req.error??Error("Identity storage open failed"));
  req.onblocked=()=>{blocked=true;reject(Error("Identity storage blocked"))};
  req.onsuccess=()=>{
   const db=req.result;
   if(blocked){db.close();return}
   if(db.version!==1||db.objectStoreNames.length!==1||!db.objectStoreNames.contains(STORE)){db.close();reject(Error("Invalid identity storage schema"));return}
   db.onversionchange=()=>db.close();resolve(db);
  };
 });
}
function transaction(db,record,allow){
 return new Promise((resolve,reject)=>{
  let tx,result,failure;
  try{
   consent(allow);
   tx=record?db.transaction(STORE,"readwrite",{durability:"strict"}):db.transaction(STORE,"readonly");
   tx.oncomplete=()=>resolve(result);
   tx.onabort=()=>reject(failure??tx.error??Error("Identity storage transaction aborted"));
   tx.onerror=()=>{failure??=tx.error??Error("Identity storage transaction failed")};
   if(record)check(tx.durability==="strict","Strict identity storage durability unavailable");
   const store=tx.objectStore(STORE);
   // add (not put) gives atomic no-overwrite semantics, including concurrent tabs.
   const req=record?store.add(record,SLOT):store.get(SLOT);
   req.onsuccess=()=>{result=req.result};
   req.onerror=()=>{failure=record&&req.error?.name==="ConstraintError"?Error("Identity already provisioned"):req.error??Error("Identity storage request failed")};
  }catch(e){failure=e;if(tx){try{tx.abort()}catch{reject(e)}}else reject(e)}
 });
}
// Explicitly generate and commit one identity. Denial after commit may leave the slot occupied.
export async function provisionPersistentIdentity({allow=()=>false,factory=globalThis.indexedDB}={}){
 consent(allow);
 const identity=await createIdentity();
 consent(allow);
 const db=await openDB(factory,true,allow);
 try{
  await transaction(db,{v:1,...identity},allow);
  consent(allow);
  const result=await validate(await transaction(db,null,allow),identity.peerId);
  consent(allow);return result;
 }finally{db.close()}
}
// The expected fingerprint must come from independent trusted local configuration.
export async function openPersistentIdentity(expectedPeerId,{allow=()=>false,factory=globalThis.indexedDB}={}){
 consent(allow);decode64(expectedPeerId,32);
 const db=await openDB(factory,false,allow);
 try{
  const result=await validate(await transaction(db,null,allow),expectedPeerId);
  consent(allow);return result;
 }finally{db.close()}
}
