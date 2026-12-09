// Research-only IndexedDB adapter for bounded, recipient-authorized P2-04b wire replicas.
import { decode64, digest } from "../../src/identity/identity.mjs";

const databaseName = "synapse-p2-05-indexeddb-research-v1";
const storeName = "replicas";
const encoder = new TextEncoder();
const grantDomain = "synapse/research/p2-05/replica-grant/v1";
const grantFields = ["network", "holder", "sender", "recipient", "id", "digest", "issued", "expires"];
const networkPattern = /^[A-Za-z0-9_-]{43}$/;
const idPattern = /^[A-Za-z0-9_-]{22}$/;

function exact(value, keys) {
  return value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
function sameGrant(left, right) {
  return exact(left, grantFields) && exact(right, grantFields) &&
    grantFields.every(key => left[key] === right[key]);
}
function scopeValues(scope) {
  if (!exact(scope, ["network", "holder", "id", "digest", "grant", "signature", "recipientSpki", "now"])) {
    throw Error("invalid replica scope shape");
  }
  if (!networkPattern.test(scope.network)) throw Error("invalid replica network encoding");
  if (!networkPattern.test(scope.holder)) throw Error("invalid replica holder encoding");
  if (!idPattern.test(scope.id)) throw Error("invalid replica id encoding");
  if (!networkPattern.test(scope.digest)) throw Error("invalid replica digest encoding");
  if (!Number.isSafeInteger(scope.now) || scope.now < 0) throw Error("invalid replica clock");
  return {
    key: JSON.stringify([scope.network, scope.holder, scope.id]),
    network: scope.network,
    holder: scope.holder,
    id: scope.id,
    digest: scope.digest,
  };
}
async function verifyGrant(scope, bound) {
  const grant = scope.grant;
  if (!sameGrant(grant, grant) || grant.network !== bound.network ||
      grant.holder !== bound.holder || grant.id !== bound.id ||
      grant.digest !== bound.digest) throw Error("grant scope mismatch");
  for (const key of ["network", "holder", "sender", "recipient", "digest"]) decode64(grant[key], 32);
  decode64(grant.id, 16);
  if (!Number.isSafeInteger(grant.issued) || !Number.isSafeInteger(grant.expires) ||
      grant.issued < 0 || grant.expires <= grant.issued ||
      grant.expires - grant.issued > 5000 ||
      grant.issued > scope.now || scope.now >= grant.expires) throw Error("grant unavailable");
  const recipientSpki = decode64(scope.recipientSpki, 91);
  if (await digest(recipientSpki) !== grant.recipient) throw Error("recipient key pin mismatch");
  const recipientKey = await crypto.subtle.importKey(
    "spki", recipientSpki, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"],
  );
  const signature = decode64(scope.signature, 64);
  const signedBytes = encoder.encode(JSON.stringify([
    grantDomain, "put/get", ...grantFields.map(key => grant[key]),
  ]));
  if (!await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" }, recipientKey, signature, signedBytes,
  )) throw Error("grant signature invalid");
}
async function recordFor(scope, wire) {
  const bound = scopeValues(scope);
  await verifyGrant(scope, bound);
  if (typeof wire !== "string") throw Error("replica wire must be text");
  const bytes = encoder.encode(wire);
  if (bytes.length < 1 || bytes.length > 1536) throw Error("replica wire size");
  const envelope = JSON.parse(wire);
  if (JSON.stringify(envelope) !== wire) throw Error("replica wire is not canonical JSON");
  const actualDigest = await digest(bytes);
  if (actualDigest !== bound.digest) throw Error("replica digest mismatch");
  return {
    ...bound,
    wire,
    byteLength: bytes.length,
    grant: Object.fromEntries(grantFields.map(key => [key, scope.grant[key]])),
    signature: scope.signature,
    recipientSpki: scope.recipientSpki,
    now: scope.now,
  };
}
function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(storeName)) {
        request.result.createObjectStore(storeName, { keyPath: "key" });
      }
    };
    request.onerror = () => reject(request.error || Error("IndexedDB open failed"));
    request.onblocked = () => reject(Error("IndexedDB open blocked"));
    request.onsuccess = () => resolve(request.result);
  });
}
function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || Error("IndexedDB transaction failed"));
    transaction.onabort = () => reject(transaction.error || Error("IndexedDB transaction aborted"));
  });
}
function requestValue(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || Error("IndexedDB request failed"));
  });
}
export async function putReplica(scope, wire) {
  const record = await recordFor(scope, wire);
  const db = await openDatabase();
  let conflict = null;
  try {
    const transaction = db.transaction(storeName, "readwrite");
    const done = transactionDone(transaction);
    const request = transaction.objectStore(storeName).get(record.key);
    request.onsuccess = () => {
      const existing = request.result;
      if (!existing) {
        transaction.objectStore(storeName).add(record);
      } else if (!exact(existing, [
        "key", "network", "holder", "id", "digest", "wire", "byteLength",
        "grant", "signature", "recipientSpki", "now",
      ]) || existing.network !== record.network || existing.holder !== record.holder ||
          existing.id !== record.id || existing.digest !== record.digest ||
          existing.wire !== record.wire || existing.byteLength !== record.byteLength ||
          !sameGrant(existing.grant, record.grant) || existing.signature !== record.signature ||
          existing.recipientSpki !== record.recipientSpki || existing.now !== record.now) {
        conflict = Error("replica conflict");
        transaction.abort();
      }
    };
    await done;
    return { stored: true, byteLength: record.byteLength, digest: record.digest };
  } catch (error) {
    if (conflict) throw conflict;
    throw error;
  } finally {
    db.close();
  }
}
export async function getReplica(scope) {
  const bound = scopeValues(scope);
  await verifyGrant(scope, bound);
  const db = await openDatabase();
  try {
    const transaction = db.transaction(storeName, "readonly");
    const done = transactionDone(transaction);
    const result = await requestValue(transaction.objectStore(storeName).get(bound.key));
    await done;
    if (result === undefined) return null;
    if (!exact(result, [
      "key", "network", "holder", "id", "digest", "wire", "byteLength",
      "grant", "signature", "recipientSpki", "now",
    ]) || result.key !== bound.key || result.network !== bound.network ||
        result.holder !== bound.holder || result.id !== bound.id ||
        result.digest !== bound.digest || !sameGrant(result.grant, scope.grant) ||
        result.signature !== scope.signature || result.recipientSpki !== scope.recipientSpki ||
        result.now !== scope.now) throw Error("replica scope corruption");
    if (typeof result.wire !== "string" || typeof result.digest !== "string") {
      throw Error("replica record encoding failure");
    }
    const bytes = encoder.encode(result.wire);
    if (bytes.length !== result.byteLength || bytes.length > 1536 ||
        await digest(bytes) !== result.digest) throw Error("replica integrity failure");
    return { wire: result.wire, digest: result.digest, byteLength: bytes.length };
  } finally {
    db.close();
  }
}
