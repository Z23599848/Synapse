// P1 lab identity primitives; ephemeral keys, no production identity claims.
const subtle = () => globalThis.crypto.subtle;
const utf8 = new TextEncoder();
export const SIGNAL_MAX_BYTES = 65536;
const MAX_LIFETIME_MS = 300000;
const MAX_CLOCK_SKEW_MS = 30000;
const ID = /^[A-Za-z0-9_-]{43}$/;
const NONCE = /^[A-Za-z0-9_-]{22}$/;
const DOMAIN = "synapse/p1/signal/v1";
const CURVE = {name:"ECDSA", namedCurve:"P-256"};
const ALG = {name:"ECDSA", hash:"SHA-256"};
const fields = ["role","sessionId","senderPeerId","recipientPeerId","issuedAtUtc","expiresAtUtc","nonce","offerDigest","sdp"];

export function encode64(bytes) {
  // Preserve the original conversion semantics, including typed-array views.
  const u8 = new Uint8Array(bytes);
  let binary = "";
  const len = u8.byteLength;
  const CHUNK_SIZE = 4096;
  for (let i = 0; i < len; i += CHUNK_SIZE) {
    binary += String.fromCharCode.apply(null, u8.subarray(i, Math.min(i + CHUNK_SIZE, len)));
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
/**
 * Decodes an unpadded canonical base64url string into a Uint8Array.
 *
 * Enforces identity-codec boundaries:
 * - Upper length cap of 256 characters (accommodates SPKI, signatures, digests, tokens; yields up to 192 decoded bytes).
 * - Nonempty input required (length 1 to 256 characters; not an arbitrary-length bulk decoder).
 * - Strict base64url alphabet ([A-Za-z0-9_-]).
 * - Canonical unpadded encoding check (rejects noncanonical padding bits or trailing padding).
 * - Optional exact decoded byte size verification (fails closed if size does not match).
 *
 * @param {string} value - Nonempty canonical base64url string (1-256 chars, <= 192 decoded bytes).
 * @param {number} [size] - Expected exact decoded byte size.
 * @returns {Uint8Array} Decoded bytes.
 * @throws {Error} If input is invalid base64url or fails canonical size check.
 */
export function decode64(value, size) {
  if(typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value) || value.length > 256) throw Error("Invalid base64url");
  const raw = atob(value.replaceAll("-","+").replaceAll("_","/"));
  const bytes = Uint8Array.from(raw, c=>c.charCodeAt(0));
  if ((size !== undefined && bytes.length !== size) || encode64(bytes)!==value) throw Error("Noncanonical base64url");
  return bytes;
}
export const randomNonce = () => encode64(crypto.getRandomValues(new Uint8Array(16)));
export async function digest(bytes) { return encode64(await subtle().digest("SHA-256", bytes)); }
export async function createIdentity() {
  const {privateKey,publicKey} = await subtle().generateKey(CURVE,false,["sign","verify"]);
  const spki = new Uint8Array(await subtle().exportKey("spki",publicKey));
  return Object.freeze({privateKey, publicKey, spki:encode64(spki), peerId:await digest(spki)});
}
function date(value) {
  if(typeof value!=="string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)) throw Error("Invalid timestamp");
  const time=Date.parse(value);
  if(!Number.isFinite(time)||new Date(time).toISOString()!==value) throw Error("Invalid timestamp");
  return time;
}
function validateBody(b,now) {
  if (!b || typeof b!=="object" || Array.isArray(b) || Object.keys(b).length!==fields.length ||
    fields.some(k=>!Object.hasOwn(b,k)||typeof b[k]!=="string")) throw Error("Invalid signal fields");
  if(!["offer","answer"].includes(b.role) || !ID.test(b.senderPeerId) || !ID.test(b.recipientPeerId) ||
     b.senderPeerId===b.recipientPeerId || !NONCE.test(b.sessionId)||!NONCE.test(b.nonce)) throw Error("Invalid signal identity");
  decode64(b.senderPeerId,32); decode64(b.recipientPeerId,32); decode64(b.sessionId,16); decode64(b.nonce,16);
  if(b.role==="offer" ? b.offerDigest!=="" : !ID.test(b.offerDigest)) throw Error("Invalid offer digest");
  if(b.role==="answer") decode64(b.offerDigest,32);
  const issued=date(b.issuedAtUtc), expires=date(b.expiresAtUtc);
  if(!Number.isFinite(now) || issued>now+MAX_CLOCK_SKEW_MS || expires<=now || expires<=issued || expires-issued>MAX_LIFETIME_MS) throw Error("Invalid signal lifetime");
  if(!b.sdp || utf8.encode(b.sdp).length>SIGNAL_MAX_BYTES) throw Error("Invalid SDP size");
}
export function signedBytes(body) {
  return utf8.encode(JSON.stringify([DOMAIN,...fields.map(k=>body[k])]));
}
export async function signSignal(identity, body, now=Date.now()) {
  validateBody(body,now);
  if(body.senderPeerId!==identity.peerId) throw Error("Wrong local identity");
  const signature=encode64(await subtle().sign(ALG,identity.privateKey,signedBytes(body)));
  const envelope={body:{...body},spki:identity.spki,signature};
  const wire=JSON.stringify(envelope);
  if(utf8.encode(wire).length>SIGNAL_MAX_BYTES) throw Error("Signal exceeds wire cap");
  return wire;
}
// Replay store is per local lab session, bounded and never silently evicts live entries.
export class ReplayGuard {
  #entries=new Map();
  constructor(limit=256) {
    if(!Number.isInteger(limit)||limit<1||limit>4096) throw Error("Invalid replay limit");
    this.limit=limit;
  }
  consume(sender,nonce,expires,now) {
    for(const [k,expiry] of this.#entries) if(expiry<=now) this.#entries.delete(k);
    const key=sender+":"+nonce;
    if(this.#entries.has(key)) throw Error("Replay");
    if(this.#entries.size>=this.limit) throw Error("Replay store full");
    this.#entries.set(key,expires);
  }
}
export async function verifySignal(wire, expected, guard, now=Date.now()) {
  if(typeof wire!=="string"||wire.length>SIGNAL_MAX_BYTES||utf8.encode(wire).length>SIGNAL_MAX_BYTES) throw Error("Signal exceeds wire cap");
  const e=JSON.parse(wire);
  if(!e||typeof e!=="object"||Array.isArray(e)||Object.keys(e).length!==3||!Object.hasOwn(e,"body")||!Object.hasOwn(e,"spki")||!Object.hasOwn(e,"signature")) throw Error("Invalid envelope");
  const b=e.body;
  validateBody(b,now);
  if(!expected||!ID.test(expected.peerId)||!ID.test(expected.localPeerId)||!["offer","answer"].includes(expected.role)||b.senderPeerId!==expected.peerId||b.recipientPeerId!==expected.localPeerId||b.role!==expected.role) throw Error("Unexpected peer or role");
  if(expected.sessionId!==undefined&&b.sessionId!==expected.sessionId) throw Error("Unexpected session");
  if(b.role==="answer"&&(!expected.sessionId||!expected.offerDigest||b.offerDigest!==expected.offerDigest)) throw Error("Unexpected offer digest");
  const spki=decode64(e.spki,91);
  if(await digest(spki)!==expected.peerId) throw Error("Untrusted key");
  const key=await subtle().importKey("spki",spki,CURVE,true,["verify"]);
  const sig=decode64(e.signature,64);
  const bytes=signedBytes(b);
  if(!await subtle().verify(ALG,key,sig,bytes)) throw Error("Invalid signature");
  if(!(guard instanceof ReplayGuard)) throw Error("Replay guard required");
  guard.consume(b.senderPeerId,b.nonce,date(b.expiresAtUtc),now);
  return Object.freeze({body:Object.freeze({...b}),digest:await digest(bytes)});
}

// SR-04a: origin-local capability replay reservations. No private keys or tokens stored.
const REPLAY_DB="synapse-lab-capability-replay-v1",REPLAY_STORE="scopes",REPLAY_LIMIT=64;
function replayScope(networkId,principal,purpose){
 decode64(networkId,32);decode64(principal,32);
 if(!["issuer","redeemer"].includes(purpose))throw Error("Invalid replay purpose");
 return JSON.stringify([networkId,principal,purpose]);
}
function replayState(state){
 if(!state||state.v!==1||!Number.isSafeInteger(state.high)||state.high<0||!Array.isArray(state.entries)||state.entries.length>REPLAY_LIMIT)throw Error("Invalid or missing persistent replay state");
 const seen=new Set();
 for(const row of state.entries){
  if(!Array.isArray(row)||row.length!==3)throw Error("Invalid replay entry");
  decode64(row[0],32);decode64(row[1],16);
  if(!Number.isSafeInteger(row[2])||row[2]<=state.high||row[2]>state.high+20000)throw Error("Invalid replay expiry");
  const k=row[0]+":"+row[1];if(seen.has(k))throw Error("Duplicate replay entry");seen.add(k);
 }
 return state;
}
function replayTransaction(db,key,update){
 return new Promise((resolve,reject)=>{
  let tx,failure,result;
  try{tx=db.transaction(REPLAY_STORE,"readwrite",{durability:"strict"});}catch(e){reject(e);return}
  tx.oncomplete=()=>resolve(result);
  tx.onabort=()=>reject(failure??tx.error??Error("Replay storage aborted"));
  tx.onerror=()=>{failure??=tx.error??Error("Replay storage error")};
  const store=tx.objectStore(REPLAY_STORE),request=store.get(key);
  request.onsuccess=()=>{try{const next=update(request.result);if(next!==undefined)store.put(next,key);result=true}catch(e){failure=e;tx.abort()}};
 });
}
const replayConstruction=Symbol("persistent replay construction");
export class PersistentReplayGuard{
 #db;#scope;#closed=false;
 constructor(db,scope,secret){if(secret!==replayConstruction)throw Error("Use openPersistentReplay");this.#db=db;this.#scope=scope}
 assertScope(networkId,principal,purpose){if(this.#closed||this.#scope!==replayScope(networkId,principal,purpose))throw Error("Persistent replay scope mismatch or closed")}
 async consume(sender,nonce,expires,now){
  if(this.#closed)throw Error("Persistent replay closed");
  decode64(sender,32);decode64(nonce,16);
  if(!Number.isSafeInteger(now)||now<0||!Number.isSafeInteger(expires)||expires<=now||expires>now+20000)throw Error("Invalid replay lifetime");
  await replayTransaction(this.#db,this.#scope,raw=>{
   const state=replayState(raw);
   if(now<state.high)throw Error("Replay clock rollback");
   const entries=state.entries.filter(row=>row[2]>now);
   if(entries.some(row=>row[0]===sender&&row[1]===nonce))throw Error("Replay");
   if(entries.length>=REPLAY_LIMIT)throw Error("Replay store full");
   entries.push([sender,nonce,expires]);return {v:1,high:now,entries};
  });
 }
 close(){this.#closed=true;this.#db.close()}
}
export async function openPersistentReplay({networkId,principal,purpose,provision=false,factory=globalThis.indexedDB}={}){
 const scope=replayScope(networkId,principal,purpose);
 if(!factory||typeof provision!=="boolean")throw Error("Persistent replay storage unavailable");
 const db=await new Promise((resolve,reject)=>{
  const req=factory.open(REPLAY_DB,1);let blocked=false;
  req.onupgradeneeded=()=>{if(!provision){req.transaction.abort();return}req.result.createObjectStore(REPLAY_STORE)};
  req.onerror=()=>reject(req.error??Error("Persistent replay open failed"));
  req.onblocked=()=>{blocked=true;reject(Error("Persistent replay storage blocked"))};
  req.onsuccess=()=>{if(blocked){req.result.close();return}resolve(req.result)};
 });
 db.onversionchange=()=>db.close();
 try{
  await replayTransaction(db,scope,raw=>{
   if(provision){if(raw!==undefined)throw Error("Replay scope already provisioned");return {v:1,high:0,entries:[]}}
   replayState(raw);
  });
  return new PersistentReplayGuard(db,scope,replayConstruction);
 }catch(e){db.close();throw e}
}
