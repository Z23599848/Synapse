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
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
}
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
