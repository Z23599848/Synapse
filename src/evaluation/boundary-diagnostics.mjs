// EVAL-001 / SEC-001: Bounded diagnostic validators and deterministic wire-boundary helpers.
// Pure local verification utilities only; no network calls, storage, or wire-format changes.
import {DISCOVERY_RESOURCE_LIMITS} from "../discovery/node.mjs";
import {LIMITS} from "../transport/session.mjs";

const enc = new TextEncoder();

export const BOUNDARY_DIAGNOSTIC_SCHEMA = "synapse/eval/boundary-diagnostics/v1";

export const PEER_DIAGNOSTIC_LIMITS = Object.freeze({
  maxEvents: 32,
  maxCloseReasonBytes: 128,
  maxElapsedMs: 24 * 60 * 60 * 1000,
  maxSerializedBytes: LIMITS.frame,
  discoveryFrameBytes: 3000
});

export const PEER_STATES = Object.freeze([
  "new",
  "making-offer",
  "waiting-answer",
  "verifying-offer",
  "answer-created",
  "verifying-answer",
  "connecting",
  "ready",
  "closed"
]);

export const PEER_EVENT_NAMES = Object.freeze([
  "created",
  "ice",
  "connection",
  "channel-attached",
  "hello-sent",
  "hello-received",
  "authenticated-ready",
  "closing"
]);

export const CONNECTION_STATES = Object.freeze([
  "new", "connecting", "connected", "disconnected", "failed", "closed"
]);
export const ICE_STATES = Object.freeze([
  "new", "checking", "connected", "completed", "disconnected", "failed", "closed"
]);
export const GATHERING_STATES = Object.freeze([
  "new", "gathering", "complete"
]);
export const CHANNEL_STATES = Object.freeze([
  "connecting", "open", "closing", "closed"
]);

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/;
const SENSITIVE_PATTERNS = Object.freeze([
  /(?:^|\s)v=0(?:\s|$)/,
  /a=candidate:/i,
  /a=ice-(?:ufrag|pwd):/i,
  /m=application\b/i,
  /Bearer\s+[A-Za-z0-9._~+/-]+/i,
  /(?:https?|wss?|turns?|stuns?):\/\//i,
  /(?:^|[^A-Za-z0-9_-])[A-Za-z0-9_-]{43}(?:[^A-Za-z0-9_-]|$)/,
  /-----BEGIN\s+[A-Z ]+-----/
]);

function check(ok, message) {
  if (!ok) throw Error(message);
}

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasExactKeys(value, keys) {
  if (!isPlainObject(value)) return false;
  const own = Object.keys(value);
  return own.length === keys.length && keys.every(k => Object.hasOwn(value, k));
}

function isSafeNonNegativeInt(value, max) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max;
}

export function isSensitiveDiagnosticText(text) {
  check(typeof text === "string", "Diagnostic text must be a string");
  if (CONTROL_CHAR_RE.test(text)) return true;
  if (enc.encode(text).length > PEER_DIAGNOSTIC_LIMITS.maxCloseReasonBytes) return true;
  return SENSITIVE_PATTERNS.some(re => re.test(text));
}

export function redactCloseReason(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") return "[redacted]";
  if (value.length === 0) return null;
  if (isSensitiveDiagnosticText(value)) return "[redacted]";
  return value;
}

function assertNullableEnum(value, allowed, label) {
  check(value === null || (typeof value === "string" && allowed.includes(value)), `Invalid ${label}`);
}

export function validatePeerDiagnostics(diag) {
  check(hasExactKeys(diag, ["state", "closeReason", "events"]), "Invalid peer diagnostic shape");
  check(typeof diag.state === "string" && PEER_STATES.includes(diag.state), "Invalid peer state");
  if (diag.closeReason !== null) {
    check(typeof diag.closeReason === "string", "Invalid peer closeReason type");
    check(enc.encode(diag.closeReason).length <= PEER_DIAGNOSTIC_LIMITS.maxCloseReasonBytes, "Peer closeReason exceeds byte cap");
    check(!CONTROL_CHAR_RE.test(diag.closeReason), "Peer closeReason contains control characters");
    check(!SENSITIVE_PATTERNS.some(re => re.test(diag.closeReason)), "Peer closeReason contains sensitive material");
  }
  check(Array.isArray(diag.events), "Peer diagnostic events must be an array");
  check(diag.events.length <= PEER_DIAGNOSTIC_LIMITS.maxEvents, "Peer diagnostic events exceed cap");
  let prevMs = 0;
  const frozenEvents = [];
  for (let i = 0; i < diag.events.length; i++) {
    check(Object.hasOwn(diag.events, i), "Sparse peer diagnostic events array");
    const entry = diag.events[i];
    check(hasExactKeys(entry, ["event", "ms", "connection", "ice", "gathering", "channel"]), "Invalid peer diagnostic event shape");
    check(typeof entry.event === "string" && PEER_EVENT_NAMES.includes(entry.event), "Invalid peer diagnostic event name");
    check(isSafeNonNegativeInt(entry.ms, PEER_DIAGNOSTIC_LIMITS.maxElapsedMs), "Invalid peer diagnostic event timestamp");
    check(entry.ms >= prevMs, "Non-monotonic peer diagnostic event timestamp");
    prevMs = entry.ms;
    assertNullableEnum(entry.connection, CONNECTION_STATES, "connection state");
    assertNullableEnum(entry.ice, ICE_STATES, "ICE state");
    assertNullableEnum(entry.gathering, GATHERING_STATES, "gathering state");
    assertNullableEnum(entry.channel, CHANNEL_STATES, "channel state");
    frozenEvents.push(Object.freeze({
      event: entry.event,
      ms: entry.ms,
      connection: entry.connection,
      ice: entry.ice,
      gathering: entry.gathering,
      channel: entry.channel
    }));
  }
  const normalized = Object.freeze({
    state: diag.state,
    closeReason: diag.closeReason,
    events: Object.freeze(frozenEvents)
  });
  check(enc.encode(JSON.stringify(normalized)).length <= PEER_DIAGNOSTIC_LIMITS.maxSerializedBytes, "Peer diagnostics exceed serialized byte cap");
  return normalized;
}

export function validateDiscoveryDiagnostics(diag) {
  check(hasExactKeys(diag, ["resources", "rate"]), "Invalid discovery diagnostic shape");
  const {resources, rate} = diag;
  check(hasExactKeys(resources, ["identities", "frames", "bytes", "inFlight"]), "Invalid discovery resources shape");
  check(isSafeNonNegativeInt(resources.identities, DISCOVERY_RESOURCE_LIMITS.identities), "Discovery identities out of bounds");
  check(isSafeNonNegativeInt(resources.frames, DISCOVERY_RESOURCE_LIMITS.totalFrames), "Discovery frames out of bounds");
  check(isSafeNonNegativeInt(resources.bytes, DISCOVERY_RESOURCE_LIMITS.totalBytes), "Discovery bytes out of bounds");
  check(isSafeNonNegativeInt(resources.inFlight, DISCOVERY_RESOURCE_LIMITS.totalInFlight), "Discovery inFlight out of bounds");
  check(resources.inFlight <= resources.frames, "Discovery inFlight exceeds frames");
  if (resources.identities === 0) {
    check(resources.frames === 0 && resources.bytes === 0 && resources.inFlight === 0, "Discovery counters nonzero without identities");
  }
  if (resources.frames === 0) {
    check(resources.bytes === 0 && resources.inFlight === 0, "Discovery bytes/inFlight nonzero without frames");
  }
  check(resources.bytes <= resources.frames * PEER_DIAGNOSTIC_LIMITS.discoveryFrameBytes, "Discovery bytes exceed frame ceiling");
  check(hasExactKeys(rate, ["enabled", "denied"]), "Invalid discovery rate shape");
  check(typeof rate.enabled === "boolean", "Discovery rate enabled flag must be boolean");
  check(isSafeNonNegativeInt(rate.denied, Number.MAX_SAFE_INTEGER), "Discovery rate denied count invalid");
  if (!rate.enabled) {
    check(rate.denied === 0, "Discovery rate denied count nonzero while disabled");
  }
  return Object.freeze({
    resources: Object.freeze({
      identities: resources.identities,
      frames: resources.frames,
      bytes: resources.bytes,
      inFlight: resources.inFlight
    }),
    rate: Object.freeze({
      enabled: rate.enabled,
      denied: rate.denied
    })
  });
}

export function buildBoundaryDiagnosticSnapshot({peer, discovery, recordedAtMs = 0} = {}) {
  check(isSafeNonNegativeInt(recordedAtMs, Number.MAX_SAFE_INTEGER), "Invalid diagnostic snapshot timestamp");
  const rawPeer = typeof peer?.diagnostics === "function" ? peer.diagnostics() : peer;
  const rawDiscovery = typeof discovery?.resourceStats === "function" && typeof discovery?.rateStats === "function"
    ? {resources: discovery.resourceStats(), rate: discovery.rateStats()}
    : discovery;
  const normalizedPeer = validatePeerDiagnostics(rawPeer);
  const normalizedDiscovery = validateDiscoveryDiagnostics(rawDiscovery);
  const snapshot = Object.freeze({
    schema: BOUNDARY_DIAGNOSTIC_SCHEMA,
    recordedAtMs,
    peer: normalizedPeer,
    discovery: normalizedDiscovery
  });
  check(enc.encode(JSON.stringify(snapshot)).length <= PEER_DIAGNOSTIC_LIMITS.maxSerializedBytes + 512, "Diagnostic snapshot exceeds serialized byte cap");
  return snapshot;
}

// Deterministic Mulberry32 PRNG for reproducible fuzzing across Node environments.
export function createDeterministicPrng(seed = 0x51a7e001) {
  check(typeof seed === "number" && Number.isInteger(seed), "PRNG seed must be an integer");
  let state = seed >>> 0;
  return function nextUint32() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

export function verifyWireFrameFuzzResult(parser, cases) {
  check(typeof parser === "function", "Fuzz parser must be a function");
  check(Array.isArray(cases) && cases.length > 0, "Fuzz cases must be a non-empty array");
  let rejected = 0;
  const accepted = [];
  for (let i = 0; i < cases.length; i++) {
    check(Object.hasOwn(cases, i), "Sparse fuzz cases array");
    const entry = cases[i];
    let threw = false;
    try {
      parser(entry);
    } catch {
      threw = true;
    }
    if (threw) rejected++;
    else accepted.push(i);
  }
  return Object.freeze({
    total: cases.length,
    rejected,
    accepted: Object.freeze(accepted)
  });
}
