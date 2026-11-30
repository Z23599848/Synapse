import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseFrame } from "../../src/transport/session.mjs";
import { digest, fingerprint, grantBytes, maxObjectBytes, openHolder } from "./offline-replication-holder.mjs";

// Proposed research codec only. No registered discovery operation or browser wiring.
const grantFields = ["network", "holder", "sender", "recipient", "id", "digest", "issued", "expires"];
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

function decodeCanonical(value, maxBytes, exactBytes) {
  if (typeof value !== "string" || value.length < 2 || value.length > Math.ceil(maxBytes * 4 / 3)) {
    throw Error("replica encoding length");
  }
  const bytes = Buffer.from(value, "base64url");
  if (bytes.length < 1 || bytes.length > maxBytes ||
      (exactBytes !== undefined && bytes.length !== exactBytes) || bytes.toString("base64url") !== value) {
    throw Error("replica encoding");
  }
  return bytes;
}

function decodeRequest(frameWire, session, nextSeq) {
  const frame = parseFrame(frameWire, session, nextSeq);
  if (frame.type !== "DISCOVERY") throw Error("replica frame type");
  const payload = JSON.parse(frame.payload);
  if (!exact(payload, ["v", "type", "id", "body"]) || payload.v !== 0 ||
      !["REPLICA_PUT", "REPLICA_GET"].includes(payload.type)) throw Error("replica request");
  decodeCanonical(payload.id, 16, 16);
  const put = payload.type === "REPLICA_PUT";
  const { body } = payload;
  if (!exact(body, put ? ["grant", "signature", "wire"] : ["grant", "signature"]) ||
      !exact(body.grant, grantFields)) throw Error("replica body");
  const grant = Object.fromEntries(grantFields.map(key => [key, body.grant[key]]));
  for (const key of ["network", "holder", "sender", "recipient", "digest"]) decodeCanonical(grant[key], 32, 32);
  decodeCanonical(grant.id, 16, 16);
  if (![grant.issued, grant.expires].every(n => Number.isSafeInteger(n) && n >= 0)) throw Error("replica time");
  const signature = decodeCanonical(body.signature, 64, 64);
  const wire = put ? decodeCanonical(body.wire, maxObjectBytes) : undefined;
  const canonicalBody = { grant, signature: body.signature, ...(put ? { wire: body.wire } : {}) };
  // Rebuild rather than stringify the parse result: rejects duplicate keys,
  // reordered fields, alternate escaping, and unsigned identity fields.
  if (JSON.stringify({ v: 0, type: payload.type, id: payload.id, body: canonicalBody }) !== frame.payload) {
    throw Error("replica canonical request");
  }
  return { put, grant, signature, wire };
}

function dispatch(holder, callerPin, frameWire, session, nextSeq) {
  const { put, grant, signature, wire } = decodeRequest(frameWire, session, nextSeq);
  return put ? holder.put(callerPin, grant, signature, wire) : holder.get(callerPin, grant, signature);
}

const token = (size, value) => Buffer.alloc(size, value).toString("base64url");
const session = token(16, 7), seq = 9;
const wrap = (payload, overrides = {}) => JSON.stringify({
  v: 1, type: "DISCOVERY", session, seq, nonce: token(16, 8),
  payload: typeof payload === "string" ? payload : JSON.stringify(payload), ...overrides,
});

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "synapse-replica-frame-"));
  const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const network = token(32, 1), holderPin = token(32, 2), sender = token(32, 3);
  const recipient = fingerprint(keys.publicKey);
  const wire = Buffer.alloc(maxObjectBytes, 4);
  const grant = { network, holder: holderPin, sender, recipient, id: token(16, 5), digest: digest(wire), issued: 1000, expires: 2000 };
  const signature = sign("sha256", grantBytes(grant), { key: keys.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url");
  let holder;
  t.after(() => { holder?.close(); rmSync(dir, { recursive: true, force: true }); });
  holder = openHolder(join(dir, "holder.sqlite"), { network, holder: holderPin, recipients: new Map([[recipient, keys.publicKey]]) }, {
    clock: () => 1000, admit: () => true, withdrawn: () => false, allow: () => true,
    global: { bytes: maxObjectBytes, objects: 1 }, recipient: { bytes: maxObjectBytes, objects: 1 },
  }, { provision: true });
  const payload = (put = true) => ({
    v: 0, type: put ? "REPLICA_PUT" : "REPLICA_GET", id: token(16, 6),
    body: { grant: { ...grant }, signature, ...(put ? { wire: wire.toString("base64url") } : {}) },
  });
  return { holder, sender, recipient, wire, payload, send: (caller, frame) => dispatch(holder, caller, frame, session, seq) };
}

test("maximum-size framed replica round trips through the existing outer parser and local holder", t => {
  const f = fixture(t);
  const put = wrap(f.payload());
  const get = wrap(f.payload(false));
  assert.equal(f.send(f.sender, put), "stored");
  assert.deepEqual(f.send(f.recipient, get), f.wire);
  t.diagnostic(`max object put frame ${Buffer.byteLength(put)} bytes; get frame ${Buffer.byteLength(get)} bytes`);
});

test("an injected caller role is rejected independently of grant fields", t => {
  const f = fixture(t);
  const payload = f.payload();
  payload.body.caller = f.sender;
  assert.throws(() => f.send(f.sender, wrap(payload)), /replica body/);
  assert.throws(() => f.send(f.recipient, wrap(f.payload())), /authorization/);
  assert.equal(f.holder.stats().objects, 0);
  f.send(f.sender, wrap(f.payload()));
  assert.throws(() => f.send(f.sender, wrap(f.payload(false))), /authorization/);
});

test("raw and encoded bounds reject max plus one and noncanonical base64url", t => {
  const f = fixture(t);
  const maximumPlusOne = f.payload();
  maximumPlusOne.body.wire = Buffer.alloc(maxObjectBytes + 1).toString("base64url");
  assert.throws(() => f.send(f.sender, wrap(maximumPlusOne)), /encoding length/);
  const badSignature = f.payload();
  badSignature.body.signature += "=";
  assert.throws(() => f.send(f.sender, wrap(badSignature)), /encoding length/);
  const badPin = f.payload();
  badPin.body.grant.network = "+" + badPin.body.grant.network.slice(1);
  assert.throws(() => f.send(f.sender, wrap(badPin)), /encoding/);
  assert.equal(f.holder.stats().objects, 0);
});

test("ambiguous JSON and verb shapes are rejected before holder mutation", t => {
  const f = fixture(t);
  const duplicate = JSON.stringify(f.payload()).replace('"v":0', '"v":0,"v":0');
  assert.throws(() => f.send(f.sender, wrap(duplicate)), /canonical request/);
  const get = f.payload(false);
  get.body.wire = f.wire.toString("base64url");
  assert.throws(() => f.send(f.recipient, wrap(get)), /replica body/);
  assert.equal(f.holder.stats().objects, 0);
});

test("outer session, sequence and size still constrain research requests", t => {
  const f = fixture(t);
  assert.throws(() => f.send(f.sender, wrap(f.payload(), { seq: seq + 1 })), /Invalid frame/);
  assert.throws(() => f.send(f.sender, wrap(f.payload(), { session: token(16, 99) })), /Invalid frame/);
  assert.throws(() => f.send(f.sender, wrap("a".repeat(3001))), /Discovery payload limit/);
  assert.throws(() => f.send(f.sender, wrap("a".repeat(4097))), /Frame size/);
  assert.equal(f.holder.stats().objects, 0);
});

test("a well-framed signed grant cannot store substituted bytes", t => {
  const f = fixture(t);
  const payload = f.payload();
  payload.body.wire = Buffer.alloc(maxObjectBytes, 9).toString("base64url");
  assert.throws(() => f.send(f.sender, wrap(payload)), /object integrity/);
  assert.equal(f.holder.stats().objects, 0);
});
