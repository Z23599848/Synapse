// EVAL-001 / SEC-001: Deterministic protocol boundary, malformed-frame fuzzing,
// consent-revocation fail-closed invariants, and bounded diagnostic validation.
// Synthetic local tests only; no live network, browser, or hardware claims.
import test from "node:test";
import assert from "node:assert/strict";
import {createIdentity, randomNonce, digest} from "../src/identity/identity.mjs";
import {LabChannel, PeerLab, LIMITS, INBOUND_AUTH_LIMITS, OUTBOUND_AUTH_LIMITS, parseFrame} from "../src/transport/session.mjs";
import {DiscoveryNode, DISCOVERY_RESOURCE_LIMITS} from "../src/discovery/node.mjs";
import {signContact} from "../src/discovery/contacts.mjs";
import {signRoute} from "../src/discovery/routes.mjs";
import {capabilityReplay, createCapabilityRequest, issueCapability, redeemCapability} from "../src/discovery/capabilities.mjs";
import {fragment, Parts, INTRO_LIMITS} from "../src/discovery/introductions.mjs";
import {
  BOUNDARY_DIAGNOSTIC_SCHEMA,
  PEER_DIAGNOSTIC_LIMITS,
  validatePeerDiagnostics,
  validateDiscoveryDiagnostics,
  buildBoundaryDiagnosticSnapshot,
  redactCloseReason,
  createDeterministicPrng,
  verifyWireFrameFuzzResult
} from "../src/evaluation/boundary-diagnostics.mjs";

const enc = new TextEncoder();

function makeMockChannel() {
  const listeners = new Map();
  const sent = [];
  const channel = {
    readyState: "open",
    bufferedAmount: 0,
    label: "synapse-p1",
    ordered: true,
    maxRetransmits: null,
    maxPacketLifeTime: null,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    emit(type, event = {}) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
    },
    send(data) {
      sent.push(data);
    },
    close() {
      this.readyState = "closed";
    }
  };
  return {channel, sent};
}

function makeMockPeerConnection() {
  const listeners = new Map();
  const pc = {
    connectionState: "new",
    iceConnectionState: "new",
    iceGatheringState: "new",
    sctp: {maxMessageSize: LIMITS.frame},
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    emit(type, event = {}) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
    },
    close() {
      this.connectionState = "closed";
      this.iceConnectionState = "closed";
    }
  };
  return pc;
}

function makeFakeDiscoveryLink(localId, peerId, {onSend = () => {}} = {}) {
  const link = {
    ready: true,
    closed: false,
    handler: null,
    sent: [],
    setDiscoveryHandler(fn) {
      this.handler = fn;
    },
    sendDiscovery(wire) {
      this.sent.push(wire);
      onSend(wire);
    },
    close() {
      this.closed = true;
      this.ready = false;
    }
  };
  return link;
}

function makeReadyPair({inboundAuthorization = null, outboundAuthorization = null} = {}) {
  const session = randomNonce();
  const a = makeMockChannel();
  const b = makeMockChannel();
  const chA = new LabChannel(a.channel, session, {initiator: true, inboundAuthorization, outboundAuthorization});
  const chB = new LabChannel(b.channel, session, {initiator: false});
  // Exchange HELLO handshake deterministically.
  chB.receive(a.sent.shift());
  chA.receive(b.sent.shift());
  assert.equal(chA.ready, true);
  assert.equal(chB.ready, true);
  return {session, a, b, chA, chB};
}

test("EVAL-001/SEC-001: parseFrame rejects deterministic seeded malformed frame fuzz corpus", () => {
  const session = randomNonce();
  const validNonce = randomNonce();
  const nextSeq = 7;
  const baseFrame = {v: 1, type: "PING", session, seq: nextSeq, nonce: validNonce};
  const next = createDeterministicPrng(0x20261226);

  const cases = [
    undefined,
    null,
    123,
    true,
    {},
    [],
    "",
    "{",
    "null",
    "[]",
    "\"string\"",
    "0",
    JSON.stringify({...baseFrame, v: 0}),
    JSON.stringify({...baseFrame, v: 2}),
    JSON.stringify({...baseFrame, v: "1"}),
    JSON.stringify({...baseFrame, type: "EXEC"}),
    JSON.stringify({...baseFrame, type: "ping"}),
    JSON.stringify({...baseFrame, type: null}),
    JSON.stringify({...baseFrame, session: randomNonce()}),
    JSON.stringify({...baseFrame, session: ""}),
    JSON.stringify({...baseFrame, seq: nextSeq - 1}),
    JSON.stringify({...baseFrame, seq: nextSeq + 1}),
    JSON.stringify({...baseFrame, seq: nextSeq + 0.5}),
    JSON.stringify({...baseFrame, seq: String(nextSeq)}),
    JSON.stringify({...baseFrame, seq: -1}),
    JSON.stringify({...baseFrame, nonce: "short"}),
    JSON.stringify({...baseFrame, nonce: validNonce.slice(0, 21) + "!"}),
    JSON.stringify({...baseFrame, nonce: 12345}),
    JSON.stringify({...baseFrame, extra: 1}),
    JSON.stringify({...baseFrame, payload: "unexpected-on-ping"}),
    "{\"v\":1,\"type\":\"PING\",\"session\":\"" + session + "\",\"seq\":7,\"nonce\":\"" + validNonce + "\",\"__proto__\":{}}",
    JSON.stringify({v: 1, type: "DISCOVERY", session, seq: nextSeq, nonce: validNonce}),
    JSON.stringify({v: 1, type: "DISCOVERY", session, seq: nextSeq, nonce: validNonce, payload: 42}),
    JSON.stringify({v: 1, type: "DISCOVERY", session, seq: nextSeq, nonce: validNonce, payload: "a".repeat(3001)}),
    // Multibyte UTF-8 exceeding 3000 bytes despite < 3000 UTF-16 code units.
    JSON.stringify({v: 1, type: "DISCOVERY", session, seq: nextSeq, nonce: validNonce, payload: "\u00e9".repeat(1501)}),
    // Frame exceeding 4096 bytes.
    " ".repeat(LIMITS.frame + 1)
  ];

  // Missing-field variants.
  for (const key of Object.keys(baseFrame)) {
    const copy = {...baseFrame};
    delete copy[key];
    cases.push(JSON.stringify(copy));
  }

  // Generate 160 deterministic seeded mutations of valid frames.
  const keys = ["v", "type", "session", "seq", "nonce", "payload", "extra"];
  const badValues = [null, undefined, 0, -1, 1.5, "", "bad", [], {}, true, false, "x".repeat(4097), "\u0000", "\u00e9".repeat(1501)];
  for (let i = 0; i < 160; i++) {
    const kind = next() % 4;
    if (kind === 0) {
      const f = {...baseFrame};
      const k = keys[next() % keys.length];
      const v = badValues[next() % badValues.length];
      if (v === undefined) delete f[k];
      else f[k] = v;
      cases.push(JSON.stringify(f));
    } else if (kind === 1) {
      const raw = JSON.stringify(baseFrame);
      const cut = 1 + (next() % (raw.length - 1));
      cases.push(raw.slice(0, cut));
    } else if (kind === 2) {
      const f = {v: 1, type: "DISCOVERY", session, seq: nextSeq, nonce: validNonce, payload: "a".repeat(3001 + (next() % 500))};
      cases.push(JSON.stringify(f));
    } else {
      const f = {...baseFrame, seq: nextSeq + 1 + (next() % 1000)};
      cases.push(JSON.stringify(f));
    }
  }

  const result = verifyWireFrameFuzzResult(w => parseFrame(w, session, nextSeq), cases);
  assert.equal(result.accepted.length, 0, `Unexpectedly accepted frame indices: ${result.accepted.join(",")}`);
  assert.equal(result.rejected, cases.length);

  // Confirm exact UTF-8 payload boundary: 3000 bytes accepted, 3001 rejected.
  const exact3000 = "\u00e9".repeat(1500);
  assert.equal(enc.encode(exact3000).length, 3000);
  const ok = parseFrame(JSON.stringify({v: 1, type: "DISCOVERY", session, seq: nextSeq, nonce: validNonce, payload: exact3000}), session, nextSeq);
  assert.equal(ok.payload, exact3000);
  assert.throws(() => parseFrame(JSON.stringify({v: 1, type: "DISCOVERY", session, seq: nextSeq, nonce: validNonce, payload: exact3000 + "x"}), session, nextSeq));
});

test("EVAL-001/SEC-001: fragment/Parts enforces canonical base64, order, UTF-8 validity, and bounds", () => {
  const sender = "A".repeat(43);
  const target = "B".repeat(43);
  const parts = fragment(JSON.stringify({ok: true}));
  assert.equal(parts.length, 1);

  const malformed = [
    // Out-of-order first chunk.
    [{source: sender, target, role: "offer", index: 1, total: 2, data: "AAAA"}],
    // Self-route.
    [{source: sender, target: sender, role: "offer", index: 0, total: 1, data: "AAAA"}],
    // Invalid role.
    [{source: sender, target, role: "relay", index: 0, total: 1, data: "AAAA"}],
    // Extra property.
    [{source: sender, target, role: "offer", index: 0, total: 1, data: "AAAA", extra: true}],
    // Total exceeds INTRO_LIMITS.parts.
    [{source: sender, target, role: "offer", index: 0, total: INTRO_LIMITS.parts + 1, data: "AAAA"}],
    // Non-canonical base64 padding bits (valid base64 chars, bad trailing bits).
    [{source: sender, target, role: "offer", index: 0, total: 1, data: "AB=="}],
    // Invalid UTF-8 byte sequence (0xff 0xfe).
    [{source: sender, target, role: "offer", index: 0, total: 1, data: "//4="}],
    // Unpadded base64.
    [{source: sender, target, role: "offer", index: 0, total: 1, data: "AA"}],
    // Non-final chunk with padding.
    [{source: sender, target, role: "offer", index: 0, total: 2, data: "A".repeat(INTRO_LIMITS.chunkChars - 1) + "="}]
  ];

  for (const seq of malformed) {
    const p = new Parts();
    assert.throws(() => {
      for (const item of seq) p.push(item);
    });
  }

  // Oversized wire rejected by fragment.
  assert.throws(() => fragment("x".repeat(INTRO_LIMITS.wireBytes + 1)), /Introduction signal cap/);
  assert.throws(() => fragment(""), /Introduction signal cap/);
});

test("EVAL-001/SEC-001: DiscoveryNode rejects malformed frames and retains bounded diagnostics", async () => {
  const local = await createIdentity();
  const remote = await createIdentity();
  const node = new DiscoveryNode(local);
  const link = makeFakeDiscoveryLink(local.peerId, remote.peerId);
  node.attach(remote.peerId, link);

  const foreignContact = await signContact(local, {seq: 1, introduce: true, now: Date.now()});
  const malformedWires = [
    null,
    42,
    "{bad-json",
    JSON.stringify({v: 1, type: "NEIGHBOR_QUERY", id: randomNonce(), body: {limit: 1}}),
    JSON.stringify({v: 0, type: "UNKNOWN_TYPE", id: randomNonce(), body: {}}),
    JSON.stringify({v: 0, type: "NEIGHBOR_QUERY", id: "bad", body: {limit: 1}}),
    JSON.stringify({v: 0, type: "NEIGHBOR_QUERY", id: randomNonce(), body: {limit: 1}, extra: 1}),
    JSON.stringify({v: 0, type: "NEIGHBOR_QUERY", id: randomNonce(), body: {limit: 0}}),
    JSON.stringify({v: 0, type: "NEIGHBOR_QUERY", id: randomNonce(), body: {limit: 17}}),
    JSON.stringify({v: 0, type: "NEIGHBOR_QUERY", id: randomNonce(), body: {limit: 1.5}}),
    JSON.stringify({v: 0, type: "NEIGHBOR_QUERY", id: randomNonce(), body: {limit: "1"}}),
    JSON.stringify({v: 0, type: "NEIGHBOR_RESPONSE", id: randomNonce(), body: {records: []}}),
    JSON.stringify({v: 0, type: "ADVERTISE", id: randomNonce(), body: {record: foreignContact}}),
    JSON.stringify({v: 0, type: "ADVERTISE", id: randomNonce(), body: {record: "{not-json"}}),
    JSON.stringify({v: 0, type: "NEIGHBOR_QUERY", id: randomNonce(), body: {limit: 1, pad: "\u00e9".repeat(1500)}})
  ];

  for (const w of malformedWires) {
    await assert.rejects(() => node.receive(remote.peerId, w));
  }

  // 3 of the 15 inputs (null, 42, and oversized multibyte UTF-8) are rejected
  // in #reserve before frame counters increment; the remaining 12 fail in #dispatch
  // and must release inFlight back to 0.
  const diag = validateDiscoveryDiagnostics({resources: node.resourceStats(), rate: node.rateStats()});
  assert.equal(diag.resources.identities, 1);
  assert.equal(diag.resources.inFlight, 0);
  assert.equal(diag.resources.frames, malformedWires.length - 3);
  assert.equal(diag.rate.enabled, false);
  assert.equal(diag.rate.denied, 0);
  node.close();
});

test("EVAL-001/SEC-001: DiscoveryNode admission provenance and restricted disclosure fail closed", async () => {
  const local = await createIdentity();
  const remote = await createIdentity();

  // restrictedAdmission rejects links without genuine PeerLab authenticated binding.
  const strict = new DiscoveryNode(local, {restrictedAdmission: true, allowAdmission: () => true});
  const unauthenticated = makeFakeDiscoveryLink(local.peerId, remote.peerId);
  assert.throws(() => strict.attach(remote.peerId, unauthenticated), /Discovery admission denied or unauthenticated binding/);
  assert.equal(strict.resourceStats().identities, 0);
  strict.close();

  // restrictedDisclosure requires literal boolean true; non-literal truthy/throw/false deny.
  for (const decision of [false, 1, "true", {}, () => { throw Error("disclosure revoked"); }]) {
    const allowDisclosure = typeof decision === "function" ? decision : () => decision;
    const node = new DiscoveryNode(local, {restrictedDisclosure: true, allowDisclosure});
    const link = makeFakeDiscoveryLink(local.peerId, remote.peerId);
    node.attach(remote.peerId, link);
    await node.advertise(true, Date.now());
    assert.equal(link.sent.length, 0);
    node.close();
  }

  // Revoking consent stops subsequent positive advertisement; withdrawal still only sent if previously disclosed.
  let allow = true;
  const node = new DiscoveryNode(local, {restrictedDisclosure: true, allowDisclosure: () => allow});
  const link = makeFakeDiscoveryLink(local.peerId, remote.peerId);
  node.attach(remote.peerId, link);
  await node.advertise(true, Date.now());
  assert.equal(link.sent.length, 1);
  allow = false;
  await node.advertise(true, Date.now() + 1);
  assert.equal(link.sent.length, 1);
  node.close();
});

test("EVAL-001/SEC-001: DiscoveryNode enforces resource/rate limits and retains counters across detach", async () => {
  const local = await createIdentity();
  const remote = await createIdentity();

  // Invalid limit overrides rejected.
  for (const bad of [
    null,
    [],
    {peerFrames: 0},
    {peerFrames: -1},
    {peerFrames: 1.5},
    {peerFrames: DISCOVERY_RESOURCE_LIMITS.peerFrames + 1},
    {unknown: 1}
  ]) {
    assert.throws(() => new DiscoveryNode(local, {limits: bad}));
  }

  // Reserved rate class requires restricted admission.
  assert.throws(() => new DiscoveryNode(local, {
    restrictedAdmission: false,
    rate: {reservedPeers: [remote.peerId]}
  }), /Reserved rate class requires restricted admission/);

  // Lifetime ceiling retained across detach/re-attach.
  const tight = new DiscoveryNode(local, {limits: {peerFrames: 2, totalFrames: 4}});
  const link1 = makeFakeDiscoveryLink(local.peerId, remote.peerId);
  tight.attach(remote.peerId, link1);
  const query = () => JSON.stringify({v: 0, type: "NEIGHBOR_QUERY", id: randomNonce(), body: {limit: 1}});
  await tight.receive(remote.peerId, query());
  await tight.receive(remote.peerId, query());
  tight.detach(remote.peerId);
  const link2 = makeFakeDiscoveryLink(local.peerId, remote.peerId);
  assert.throws(() => tight.attach(remote.peerId, link2), /Discovery lifetime budget exhausted/);
  assert.equal(tight.resourceStats().frames, 2);
  tight.close();

  // Rate limiter burst exhaustion + regressing clock fail-closed.
  let now = 1000;
  const rated = new DiscoveryNode(local, {
    rate: {
      peerBurst: 1,
      peerPerSecond: 1,
      sharedBurst: 2,
      sharedPerSecond: 1,
      clock: () => now
    }
  });
  const linkR = makeFakeDiscoveryLink(local.peerId, remote.peerId);
  rated.attach(remote.peerId, linkR);
  await rated.receive(remote.peerId, query());
  await assert.rejects(() => rated.receive(remote.peerId, query()), /Discovery rate budget exhausted/);
  assert.equal(rated.rateStats().enabled, true);
  assert.equal(rated.rateStats().denied, 1);

  now = 999;
  await assert.rejects(() => rated.receive(remote.peerId, query()), /Invalid or regressing discovery rate clock/);
  const validated = validateDiscoveryDiagnostics({resources: rated.resourceStats(), rate: rated.rateStats()});
  assert.equal(validated.resources.inFlight, 0);
  assert.equal(validated.rate.denied, 1);
  rated.close();
});

test("EVAL-001/SEC-001: LabChannel inbound and outbound consent revocation fail closed", async () => {
  // Inbound: non-literal truthy return denies and closes without dispatch.
  for (const decision of [false, 1, "true", {}, null, undefined, () => { throw Error("boom"); }]) {
    const checkFn = typeof decision === "function" ? decision : () => decision;
    const {session, a, b, chA} = makeReadyPair({inboundAuthorization: {check: checkFn, timeoutMs: INBOUND_AUTH_LIMITS.minTimeoutMs}});
    const pingWire = JSON.stringify({v: 1, type: "PING", session, seq: 2, nonce: randomNonce()});
    chA.receive(pingWire);
    await new Promise(r => setTimeout(r, 20));
    assert.equal(chA.closed, true);
    assert.equal(chA.receivedPings, 0);
    assert.equal(a.sent.length, 0);
    b.channel.close();
  }

  // Outbound: consent revoked before drain blocks PING transmission.
  let allowOut = true;
  const outPair = makeReadyPair({outboundAuthorization: {check: () => allowOut, timeoutMs: OUTBOUND_AUTH_LIMITS.minTimeoutMs}});
  allowOut = false;
  const pingPromise = outPair.chA.ping();
  await assert.rejects(pingPromise, /Outbound authorization denied/);
  assert.equal(outPair.chA.closed, true);
  assert.equal(outPair.a.sent.length, 0);
  outPair.chB.close();
});

test("EVAL-001/SEC-001: capability issuance and redemption fail closed on consent revocation", async () => {
  const issuer = await createIdentity();
  const requester = await createIdentity();
  const target = await createIdentity();
  const networkId = await digest(enc.encode("synapse-eval-001-test-net"));
  const endpoint = "https://mailbox.example.test/mailbox";
  const now = 1_700_000_000_000;
  const routeWire = await signRoute(target, {networkId, seq: 1, endpoints: [endpoint], now});

  // Non-literal truthy consent rejected during request creation.
  for (const bad of [false, 1, "true", {}, () => { throw Error("revoked"); }]) {
    const allow = typeof bad === "function" ? bad : () => bad;
    await assert.rejects(
      () => createCapabilityRequest(requester, routeWire, {networkId, target: target.peerId, endpoint, role: "offer", allow, now}),
      /Capability authorization denied|revoked/
    );
  }

  const reqWire = await createCapabilityRequest(requester, routeWire, {
    networkId, target: target.peerId, endpoint, role: "offer", allow: () => true, now
  });

  // Consent revoked during async mint fails closed.
  let allowIssue = true;
  const mintToken = async () => {
    allowIssue = false;
    return "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  };
  await assert.rejects(
    () => issueCapability(issuer, reqWire, routeWire, {allow: () => allowIssue, mint: mintToken, replay: capabilityReplay(), clock: () => now}),
    /Capability authorization denied/
  );

  // Valid issuance followed by redemption denied when consent is false.
  const grantWire = await issueCapability(issuer, reqWire, routeWire, {
    allow: () => true,
    mint: async () => "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    replay: capabilityReplay(),
    clock: () => now
  });
  await assert.rejects(
    () => redeemCapability(grantWire, reqWire, routeWire, {
      issuer: issuer.peerId, requester: requester.peerId, allow: () => false, replay: capabilityReplay(), now
    }),
    /Capability authorization denied/
  );
});

test("EVAL-001/SEC-001: bounded diagnostic snapshot validates live PeerLab/Discovery and rejects leaks", async () => {
  const local = await createIdentity();
  const remote = await createIdentity();
  const peer = new PeerLab(local, remote.peerId, {pcFactory: () => makeMockPeerConnection()});
  const discovery = new DiscoveryNode(local);

  const snapshot = buildBoundaryDiagnosticSnapshot({peer, discovery, recordedAtMs: 12345});
  assert.equal(snapshot.schema, BOUNDARY_DIAGNOSTIC_SCHEMA);
  assert.equal(Object.isFrozen(snapshot), true);
  assert.equal(Object.isFrozen(snapshot.peer), true);
  assert.equal(Object.isFrozen(snapshot.peer.events), true);
  assert.equal(Object.isFrozen(snapshot.discovery), true);
  assert.equal(Object.isFrozen(snapshot.discovery.resources), true);
  assert.equal(Object.isFrozen(snapshot.discovery.rate), true);
  assert.equal(snapshot.peer.state, "new");
  assert.equal(snapshot.peer.events[0].event, "created");

  peer.close("Channel closed");
  const closedSnapshot = buildBoundaryDiagnosticSnapshot({peer, discovery, recordedAtMs: 12350});
  assert.equal(closedSnapshot.peer.state, "closed");
  assert.equal(closedSnapshot.peer.closeReason, "Channel closed");
  discovery.close();

  // Sensitive material in closeReason fails closed.
  for (const leaked of [
    "v=0 o=- 1 2 IN IP4 127.0.0.1",
    "a=candidate:1 1 udp 2122260223 192.0.2.1 54321 typ host",
    "a=ice-pwd:supersecretpassword",
    "m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
    "Authorization: Bearer abc.def.ghi",
    "failed contacting https://mailbox.example.test/mailbox",
    `peer ${remote.peerId} failed`,
    "bad\nreason",
    "x".repeat(PEER_DIAGNOSTIC_LIMITS.maxCloseReasonBytes + 1)
  ]) {
    assert.throws(() => validatePeerDiagnostics({state: "closed", closeReason: leaked, events: []}));
    assert.equal(redactCloseReason(leaked), "[redacted]");
  }
  assert.equal(redactCloseReason(null), null);
  assert.equal(redactCloseReason("Peer failed"), "Peer failed");

  // Extra fields, sparse events, >32 events, non-monotonic ms, invalid enums rejected.
  const baseEvent = {event: "created", ms: 0, connection: "new", ice: "new", gathering: "new", channel: null};
  const sparse = new Array(2);
  sparse[1] = baseEvent;
  for (const badPeer of [
    null,
    {state: "new", closeReason: null, events: [], sdp: "leaked"},
    {state: "unknown", closeReason: null, events: []},
    {state: "new", closeReason: null, events: sparse},
    {state: "new", closeReason: null, events: Array.from({length: 33}, () => ({...baseEvent}))},
    {state: "new", closeReason: null, events: [{...baseEvent, ms: 10}, {...baseEvent, ms: 5}]},
    {state: "new", closeReason: null, events: [{...baseEvent, event: "arbitrary"}]},
    {state: "new", closeReason: null, events: [{...baseEvent, extra: 1}]},
    {state: "new", closeReason: null, events: [{...baseEvent, connection: "spoofed"}]}
  ]) {
    assert.throws(() => validatePeerDiagnostics(badPeer));
  }

  // Discovery diagnostic invariant violations rejected.
  for (const badDisc of [
    null,
    {resources: {identities: 0, frames: 1, bytes: 10, inFlight: 0}, rate: {enabled: false, denied: 0}},
    {resources: {identities: 1, frames: 0, bytes: 1, inFlight: 0}, rate: {enabled: false, denied: 0}},
    {resources: {identities: 1, frames: 1, bytes: 10, inFlight: 2}, rate: {enabled: false, denied: 0}},
    {resources: {identities: 1, frames: 1, bytes: 3001, inFlight: 0}, rate: {enabled: false, denied: 0}},
    {resources: {identities: DISCOVERY_RESOURCE_LIMITS.identities + 1, frames: 1, bytes: 10, inFlight: 0}, rate: {enabled: false, denied: 0}},
    {resources: {identities: 1, frames: DISCOVERY_RESOURCE_LIMITS.totalFrames + 1, bytes: 10, inFlight: 0}, rate: {enabled: false, denied: 0}},
    {resources: {identities: 1, frames: 1, bytes: 10, inFlight: 0}, rate: {enabled: false, denied: 1}},
    {resources: {identities: 1, frames: 1, bytes: 10, inFlight: 0}, rate: {enabled: true, denied: -1}},
    {resources: {identities: 1, frames: 1, bytes: 10, inFlight: 0, peerId: remote.peerId}, rate: {enabled: false, denied: 0}}
  ]) {
    assert.throws(() => validateDiscoveryDiagnostics(badDisc));
  }
});
