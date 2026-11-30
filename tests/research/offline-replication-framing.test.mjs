import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LIMITS, parseFrame } from "../../src/transport/session.mjs";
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

// Local correlation model. The caller supplies a verified binding and the next
// P1 sequence; this fixture itself does not authenticate a browser channel.
function responses(expectedBinding, sessionId, clock) {
  const bindingMatches = b => b?.local === expectedBinding.local && b?.peerId === expectedBinding.peerId;
  const requests = new Map();
  let high = 0;
  function now() {
    const time = clock();
    if (!Number.isSafeInteger(time) || time < high) throw Error("response clock");
    high = time;
    for (const request of requests.values()) {
      if (request.state === "pending" && time >= request.deadline) request.state = "expired";
    }
    return time;
  }
  return {
    start({ id, operation, grantDigest, objectDigest, length }) {
      const time = now();
      decodeCanonical(id, 16, 16);
      decodeCanonical(grantDigest, 32, 32);
      decodeCanonical(objectDigest, 32, 32);
      if (!["put", "get"].includes(operation) || !Number.isSafeInteger(length) || length < 1 || length > maxObjectBytes ||
          time > Number.MAX_SAFE_INTEGER - 5_000) throw Error("reply expectation");
      if (requests.has(id)) throw Error("duplicate request ID");
      if (requests.size >= 16) throw Error("request ID budget");
      if ([...requests.values()].filter(request => request.state === "pending").length >= 4) throw Error("in-flight budget");
      requests.set(id, { operation, grantDigest, objectDigest, length, state: "pending", deadline: time + 5_000 });
    },
    accept(frameWire, binding, nextSeq) {
      if (!bindingMatches(binding)) throw Error("reply peer binding");
      now();
      const frame = parseFrame(frameWire, sessionId, nextSeq);
      if (frame.type !== "DISCOVERY") throw Error("reply frame type");
      const payload = JSON.parse(frame.payload);
      if (!exact(payload, ["v", "type", "id", "body"]) || payload.v !== 0 || payload.type !== "REPLICA_RESULT") {
        throw Error("reply shape");
      }
      decodeCanonical(payload.id, 16, 16);
      const request = requests.get(payload.id);
      if (!request) throw Error("unsolicited reply");
      if (request.state === "expired") throw Error("reply expired");
      const { body } = payload;
      if (request.state === "done") {
        throw Error(digest(frame.payload) === request.resultDigest ? "reply replay" : "reply conflict");
      }
      const denied = body?.status === "unavailable";
      const wantsWire = request.operation === "get" && !denied;
      const fields = ["operation", "status", ...(!denied ? ["grantDigest", "objectDigest", "length"] : []), ...(wantsWire ? ["wire"] : [])];
      if (!exact(body, fields) || body.operation !== request.operation ||
          (!denied && body.status !== (wantsWire ? "replica" : "stored"))) throw Error("reply body");
      if (!denied && (body.grantDigest !== request.grantDigest || body.objectDigest !== request.objectDigest ||
          body.length !== request.length)) throw Error("reply expectation mismatch");
      const wire = wantsWire ? decodeCanonical(body.wire, maxObjectBytes, request.length) : undefined;
      if (wire && digest(wire) !== request.objectDigest) throw Error("reply object integrity");
      const canonical = Object.fromEntries(fields.map(key => [key, body[key]]));
      if (JSON.stringify({ v: 0, type: "REPLICA_RESULT", id: payload.id, body: canonical }) !== frame.payload) {
        throw Error("reply canonical");
      }
      requests.set(payload.id, { state: "done", resultDigest: digest(frame.payload) });
      return wire ? { status: body.status, wire } : { status: body.status };
    },
  };
}

const replyBinding = Object.freeze({ local: token(32, 6), peerId: token(32, 7) });
const expectation = (operation = "get", id = token(16, 9)) => {
  const wire = Buffer.alloc(maxObjectBytes, 8);
  return { id, operation, grantDigest: token(32, 5), objectDigest: digest(wire), length: wire.length, wire };
};
const reply = (request, status = request.operation === "get" ? "replica" : "stored") => ({
  v: 0, type: "REPLICA_RESULT", id: request.id,
  body: {
    operation: request.operation, status,
    ...(status !== "unavailable" ? {
      grantDigest: request.grantDigest, objectDigest: request.objectDigest, length: request.length,
    } : {}),
    ...(status === "replica" ? { wire: request.wire.toString("base64url") } : {}),
  },
});

test("bound get result verifies the maximum-size bytes; put result only reports storage", t => {
  const tracker = responses(replyBinding, session, () => 1000);
  const get = expectation();
  const put = expectation("put", token(16, 10));
  tracker.start(get);
  tracker.start(put);
  const frame = wrap(reply(get));
  assert.deepEqual(tracker.accept(frame, replyBinding, seq), { status: "replica", wire: get.wire });
  assert.deepEqual(tracker.accept(wrap(reply(put)), replyBinding, seq), { status: "stored" });
  t.diagnostic(`max get reply: ${Buffer.byteLength(parseFrame(frame, session, seq).payload)} payload bytes, ${Buffer.byteLength(frame)} framed bytes`);
});

test("unsolicited reply, wrong authenticated peer, session or operation cannot consume a request", () => {
  const tracker = responses(replyBinding, session, () => 1000);
  const request = expectation();
  const frame = wrap(reply(request));
  assert.throws(() => tracker.accept(frame, replyBinding, seq), /unsolicited/);
  tracker.start(request);
  assert.throws(() => tracker.accept(frame, { ...replyBinding, peerId: token(32, 8) }, seq), /peer binding/);
  assert.throws(() => tracker.accept(wrap(reply(request), { session: token(16, 99) }), replyBinding, seq), /Invalid frame/);
  assert.throws(() => tracker.accept(wrap(reply({ ...request, operation: "put" })), replyBinding, seq), /reply body/);
  assert.equal(tracker.accept(frame, replyBinding, seq).status, "replica");
});

test("reply binds expected grant/object/length and verifies the recovered digest", () => {
  const tracker = responses(replyBinding, session, () => 1000);
  const request = expectation();
  tracker.start(request);
  for (const altered of [{ grantDigest: token(32, 99) }, { objectDigest: token(32, 99) }, { length: 1535 }]) {
    assert.throws(() => tracker.accept(wrap(reply({ ...request, ...altered })), replyBinding, seq), /expectation mismatch/);
  }
  assert.throws(() => tracker.accept(wrap(reply({ ...request, wire: Buffer.alloc(1535) })), replyBinding, seq), /encoding/);
  assert.throws(() => tracker.accept(wrap(reply({ ...request, wire: Buffer.alloc(1537) })), replyBinding, seq), /encoding length/);
  assert.throws(() => tracker.accept(wrap(reply({ ...request, wire: Buffer.alloc(1536, 99) })), replyBinding, seq), /object integrity/);
  assert.equal(tracker.accept(wrap(reply(request)), replyBinding, seq).status, "replica");
});

test("completed IDs reject exact replay and conflicting status without storing a second result", () => {
  const tracker = responses(replyBinding, session, () => 1000);
  const request = expectation();
  tracker.start(request);
  assert.throws(() => tracker.start(request), /duplicate request ID/);
  tracker.accept(wrap(reply(request)), replyBinding, seq);
  assert.throws(() => tracker.start(request), /duplicate request ID/);
  // A fresh outer sequence cannot bypass per-request replay tracking.
  assert.throws(() => tracker.accept(wrap(reply(request), { seq: seq + 1 }), replyBinding, seq + 1), /reply replay/);
  assert.throws(() => tracker.accept(wrap(reply(request, "unavailable")), replyBinding, seq), /reply conflict/);
});

test("timeouts free in-flight slots without permitting ID reuse; total state is bounded", () => {
  let time = 1000;
  const tracker = responses(replyBinding, session, () => time);
  const request = value => expectation("get", token(16, value));
  for (let i = 0; i < 4; i++) tracker.start(request(i));
  assert.throws(() => tracker.start(request(4)), /in-flight budget/);
  time = 6000;
  assert.throws(() => tracker.accept(wrap(reply(request(0))), replyBinding, seq), /reply expired/);
  assert.throws(() => tracker.start(request(0)), /duplicate request ID/);
  for (let i = 4; i < 16; i++) {
    tracker.start(request(i));
    tracker.accept(wrap(reply(request(i), "unavailable")), replyBinding, seq);
  }
  assert.throws(() => tracker.start(request(16)), /request ID budget/);
  time--;
  assert.throws(() => tracker.start(request(17)), /response clock/);
});

test("external denial contains only operation and generic status", () => {
  const tracker = responses(replyBinding, session, () => 1000);
  const request = expectation();
  tracker.start(request);
  const denied = reply(request, "unavailable");
  assert.throws(() => tracker.accept(wrap({ ...denied, body: { ...denied.body, reason: "withdrawn" } }), replyBinding, seq), /reply body/);
  assert.deepEqual(tracker.accept(wrap(denied), replyBinding, seq), { status: "unavailable" });
});

test("worst-width reply and standalone refresh models fit existing framing caps", t => {
  const request = expectation();
  const maxSeq = Number.MAX_SAFE_INTEGER;
  const maxReply = wrap(reply(request), { seq: maxSeq });
  const snapshot = Buffer.alloc(512, 1).toString("base64url");
  const refresh = wrap({ v: 0, type: "REPLICA_REFRESH", id: request.id, body: { snapshot } }, { seq: maxSeq });
  const sizes = [maxReply, refresh].map(frame => {
    const parsed = parseFrame(frame, session, maxSeq);
    return [Buffer.byteLength(parsed.payload), Buffer.byteLength(frame)];
  });
  assert.ok(sizes.every(([payload, frame]) => payload <= 3000 && frame <= LIMITS.frame));
  t.diagnostic(`modeled max reply payload/frame ${sizes[0].join("/")}; standalone refresh ${sizes[1].join("/")} bytes`);
});
