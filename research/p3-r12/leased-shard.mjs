// P3-R12: Lease-gated activation framing, Multi-Paxos + shard multiplexing over PeerLab, and logit digest.
// Pure ESM, zero external dependencies.
import {authenticatedPeerBinding} from '../../src/transport/session.mjs';
import {assertValidPeerId} from '../../src/consensus/ballot.mjs';
import {decodePaxosFrame, PAXOS_PROTOCOL_VERSION} from '../../src/consensus/wire.mjs';
import {MAX_PEERLAB_PAXOS_BYTES} from '../../src/consensus/peerlab-bridge.mjs';

export const LEASED_SHARD_PROTOCOL = 'synapse.p3.leased-shard.v1';
export const MAX_LEASED_FRAME_BYTES = 640;
export const HIDDEN_DIM = 8;
export const MAX_SEQ = 8;

const ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const SHARD_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const utf8 = new TextEncoder();

function assertRegex(val, re, label) {
  if (typeof val !== 'string' || !re.test(val)) {
    throw new TypeError(`Invalid ${label}`);
  }
  return val;
}

function assertFiniteHidden(hidden) {
  const isArr = Array.isArray(hidden) || hidden instanceof Float32Array || hidden instanceof Float64Array;
  if (!isArr || hidden.length !== HIDDEN_DIM) {
    throw new TypeError('Invalid hidden vector length');
  }
  const out = new Array(HIDDEN_DIM);
  for (let i = 0; i < HIDDEN_DIM; i++) {
    const v = hidden[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new TypeError('Non-finite hidden activation');
    }
    out[i] = Math.fround(v);
  }
  return out;
}

export function encodeLeasedActivation({jobId, shardId, leaseEpoch, from, stage, pos, hidden} = {}) {
  assertRegex(jobId, ID_RE, 'jobId');
  assertRegex(shardId, SHARD_RE, 'shardId');
  if (!Number.isSafeInteger(leaseEpoch) || leaseEpoch < 1) {
    throw new RangeError('Invalid leaseEpoch');
  }
  assertValidPeerId(from, 'from');
  if (stage !== 'hidden-in' && stage !== 'hidden-out') {
    throw new TypeError('Invalid activation stage');
  }
  if (!Number.isSafeInteger(pos) || pos < 0 || pos >= MAX_SEQ) {
    throw new RangeError('Invalid sequence pos');
  }
  const vals = assertFiniteHidden(hidden);
  const wire = JSON.stringify({
    v: LEASED_SHARD_PROTOCOL,
    jobId,
    shardId,
    leaseEpoch,
    from,
    stage,
    pos,
    hidden: vals
  });
  if (utf8.encode(wire).byteLength > MAX_LEASED_FRAME_BYTES) {
    throw new RangeError('Leased activation exceeds MAX_LEASED_FRAME_BYTES');
  }
  return wire;
}

export function decodeLeasedActivation(
  raw,
  {expectedJobId, expectedShardId, expectedEpoch, expectedFrom, expectedStage, expectedPos} = {}
) {
  if (typeof raw !== 'string' || raw.length === 0) {
    throw new TypeError('Frame must be a non-empty string');
  }
  if (utf8.encode(raw).byteLength > MAX_LEASED_FRAME_BYTES) {
    throw new RangeError('Leased activation exceeds MAX_LEASED_FRAME_BYTES');
  }
  let obj;
  try {
    obj = JSON.parse(raw);
  } catch {
    throw new SyntaxError('Malformed leased activation JSON');
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new TypeError('Leased activation must be an object');
  }
  const keys = Object.keys(obj);
  for (const k of keys) {
    if (FORBIDDEN_KEYS.has(k)) throw new TypeError(`Forbidden key: ${k}`);
  }
  const expectedKeys = ['v', 'jobId', 'shardId', 'leaseEpoch', 'from', 'stage', 'pos', 'hidden'];
  if (keys.length !== expectedKeys.length || !expectedKeys.every((k) => Object.hasOwn(obj, k))) {
    throw new TypeError('Unexpected leased activation schema');
  }
  if (obj.v !== LEASED_SHARD_PROTOCOL) {
    throw new TypeError('Unsupported leased shard protocol version');
  }
  assertRegex(obj.jobId, ID_RE, 'jobId');
  assertRegex(obj.shardId, SHARD_RE, 'shardId');
  if (!Number.isSafeInteger(obj.leaseEpoch) || obj.leaseEpoch < 1) {
    throw new RangeError('Invalid leaseEpoch');
  }
  assertValidPeerId(obj.from, 'from');
  if (obj.stage !== 'hidden-in' && obj.stage !== 'hidden-out') {
    throw new TypeError('Invalid activation stage');
  }
  if (!Number.isSafeInteger(obj.pos) || obj.pos < 0 || obj.pos >= MAX_SEQ) {
    throw new RangeError('Invalid activation pos');
  }
  if (!Array.isArray(obj.hidden) || obj.hidden.length !== HIDDEN_DIM) {
    throw new TypeError('Invalid hidden vector');
  }
  const hidden = new Float32Array(HIDDEN_DIM);
  for (let i = 0; i < HIDDEN_DIM; i++) {
    const v = obj.hidden[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new TypeError('Non-finite activation element');
    }
    hidden[i] = v;
  }

  if (expectedJobId !== undefined && obj.jobId !== expectedJobId) {
    throw new TypeError('jobId mismatch');
  }
  if (expectedShardId !== undefined && obj.shardId !== expectedShardId) {
    throw new TypeError('shardId mismatch');
  }
  if (expectedEpoch !== undefined && obj.leaseEpoch !== expectedEpoch) {
    throw new RangeError('leaseEpoch mismatch');
  }
  if (expectedFrom !== undefined && obj.from !== expectedFrom) {
    throw new TypeError('from sender mismatch');
  }
  if (expectedStage !== undefined && obj.stage !== expectedStage) {
    throw new TypeError('stage mismatch');
  }
  if (expectedPos !== undefined && obj.pos !== expectedPos) {
    throw new RangeError('pos mismatch');
  }

  return {
    v: obj.v,
    jobId: obj.jobId,
    shardId: obj.shardId,
    leaseEpoch: obj.leaseEpoch,
    from: obj.from,
    stage: obj.stage,
    pos: obj.pos,
    hidden
  };
}

export function assertAuthorizedWorkerLease(coordinator, {jobId, shardId, workerId, leaseEpoch} = {}) {
  if (!coordinator || typeof coordinator.getLease !== 'function') {
    throw new TypeError('ComputeLeaseCoordinator required');
  }
  assertRegex(jobId, ID_RE, 'jobId');
  assertRegex(shardId, SHARD_RE, 'shardId');
  assertValidPeerId(workerId, 'workerId');
  if (!Number.isSafeInteger(leaseEpoch) || leaseEpoch < 1) {
    throw new RangeError('Invalid leaseEpoch');
  }

  const lease = coordinator.getLease(jobId, shardId);
  if (!lease) {
    throw new Error('lease-not-authorized');
  }
  if (lease.status !== 'active') {
    throw new Error(`lease-not-active:${lease.status}`);
  }
  if (lease.owner !== workerId) {
    throw new Error('lease-owner-mismatch');
  }
  if (lease.epoch !== leaseEpoch) {
    throw new Error('lease-epoch-mismatch');
  }
  return {authorized: true, lease};
}

export async function runWithAuthorizedWorkerLease(coordinator, leaseArgs, operation) {
  if (typeof operation !== 'function') {
    throw new TypeError('Worker operation callback required');
  }
  assertAuthorizedWorkerLease(coordinator, leaseArgs);
  const result = await operation();
  // GPU work may finish after an asynchronously delivered revoke. Do not let
  // that stale result escape to the host under the old epoch.
  assertAuthorizedWorkerLease(coordinator, leaseArgs);
  return result;
}

export async function sha256LogitsHex(logitsBatch) {
  if (!Array.isArray(logitsBatch) || logitsBatch.length === 0) {
    throw new TypeError('Non-empty logitsBatch array required');
  }
  const rowLen = logitsBatch[0].length;
  const flat = new Float32Array(logitsBatch.length * rowLen);
  for (let t = 0; t < logitsBatch.length; t++) {
    const row = logitsBatch[t];
    if (!row || row.length !== rowLen) {
      throw new TypeError('Inconsistent logit row length');
    }
    for (let i = 0; i < rowLen; i++) {
      const v = row[i];
      if (!Number.isFinite(v)) throw new TypeError('Non-finite logit in digest');
      flat[t * rowLen + i] = v;
    }
  }
  const digest = await crypto.subtle.digest('SHA-256', flat.buffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export class AuthenticatedShardMux {
  constructor({clusterId, localPeerId, members, onPaxosFrame, onActivationFrame, consent = true} = {}) {
    if (consent !== true) {
      throw new Error('Explicit consent required for AuthenticatedShardMux');
    }
    assertRegex(clusterId, ID_RE, 'clusterId');
    assertValidPeerId(localPeerId, 'localPeerId');
    if (!Array.isArray(members) || members.length === 0) {
      throw new TypeError('Non-empty members array required');
    }
    const allowedPeers = new Set();
    for (const m of members) {
      assertValidPeerId(m, 'member');
      if (allowedPeers.has(m)) throw new TypeError(`Duplicate member: ${m}`);
      allowedPeers.add(m);
    }
    if (!allowedPeers.has(localPeerId)) {
      throw new TypeError('localPeerId must be in members');
    }
    if (typeof onPaxosFrame !== 'function' || typeof onActivationFrame !== 'function') {
      throw new TypeError('onPaxosFrame and onActivationFrame callbacks required');
    }

    this.clusterId = clusterId;
    this.localPeerId = localPeerId;
    this.allowedPeers = allowedPeers;
    this.onPaxosFrame = onPaxosFrame;
    this.onActivationFrame = onActivationFrame;
    this.links = new Map();
    this._closeWaiters = new Map(); // remotePeerId -> Set<() => void>
    this._stats = {
      sent: 0,
      paxosReceived: 0,
      activationReceived: 0,
      spoofRejected: 0,
      unknownProtocolRejected: 0,
      decodeRejected: 0,
      oversizeRejected: 0,
      detached: 0
    };
  }

  attach(link) {
    const binding = authenticatedPeerBinding(link);
    if (!binding || !link || !link.ready || link.closed) {
      throw new Error('Authenticated ready LabChannel required');
    }
    if (binding.local !== this.localPeerId) {
      throw new Error('LabChannel local identity mismatch');
    }
    if (!this.allowedPeers.has(binding.peerId) || binding.peerId === this.localPeerId) {
      throw new Error('Peer is not an authorized cluster member');
    }
    if (this.links.has(binding.peerId)) {
      throw new Error(`Peer ${binding.peerId} already attached`);
    }
    link.setDiscoveryHandler((payload) => this.#handleInbound(binding.peerId, payload));
    this.links.set(binding.peerId, link);
    return {peerId: binding.peerId};
  }

  onPeerDisconnect(peerId, fn) {
    let set = this._closeWaiters.get(peerId);
    if (!set) {
      set = new Set();
      this._closeWaiters.set(peerId, set);
    }
    set.add(fn);
    return () => set.delete(fn);
  }

  isAttached(peerId) {
    const link = this.links.get(peerId);
    return Boolean(link && link.ready && !link.closed);
  }

  #notifyDisconnect(peerId) {
    const set = this._closeWaiters.get(peerId);
    if (!set) return;
    for (const fn of [...set]) {
      try { fn(); } catch {}
    }
  }

  #handleInbound(authenticatedRemoteId, payload) {
    if (!this.links.has(authenticatedRemoteId) || typeof payload !== 'string') {
      this._stats.decodeRejected++;
      return;
    }
    let peek;
    try {
      peek = JSON.parse(payload);
    } catch {
      this._stats.decodeRejected++;
      return;
    }
    const version = peek?.v;

    if (version === PAXOS_PROTOCOL_VERSION) {
      let decoded;
      try {
        decoded = decodePaxosFrame(payload, {
          clusterId: this.clusterId,
          allowedPeers: this.allowedPeers
        });
      } catch {
        this._stats.decodeRejected++;
        return;
      }
      if (decoded.from !== authenticatedRemoteId) {
        this._stats.spoofRejected++;
        return;
      }
      this._stats.paxosReceived++;
      try {
        this.onPaxosFrame(payload, decoded);
      } catch {}
      return;
    }

    if (version === LEASED_SHARD_PROTOCOL) {
      let decoded;
      try {
        decoded = decodeLeasedActivation(payload, {expectedFrom: authenticatedRemoteId});
      } catch (err) {
        if (err.message === 'from sender mismatch') {
          this._stats.spoofRejected++;
        } else {
          this._stats.decodeRejected++;
        }
        return;
      }
      this._stats.activationReceived++;
      try {
        this.onActivationFrame(decoded, authenticatedRemoteId);
      } catch {}
      return;
    }

    this._stats.unknownProtocolRejected++;
  }

  send(targetPeerId, wire) {
    if (typeof wire !== 'string' || wire.length === 0) {
      throw new TypeError('Encoded wire string required');
    }
    if (targetPeerId === this.localPeerId) {
      this._stats.sent++;
      queueMicrotask(() => {
        try {
          const peek = JSON.parse(wire);
          if (peek?.v === PAXOS_PROTOCOL_VERSION) {
            this.onPaxosFrame(wire);
          }
        } catch {}
      });
      return true;
    }
    if (utf8.encode(wire).byteLength > MAX_PEERLAB_PAXOS_BYTES) {
      this._stats.oversizeRejected++;
      throw new RangeError('Frame exceeds PeerLab discovery limit');
    }
    const link = this.links.get(targetPeerId);
    if (!link || !link.ready || link.closed) {
      if (link?.closed) {
        this.links.delete(targetPeerId);
        this._stats.detached++;
        this.#notifyDisconnect(targetPeerId);
      }
      return false;
    }
    try {
      link.sendDiscovery(wire);
      this._stats.sent++;
      return true;
    } catch {
      this.links.delete(targetPeerId);
      this._stats.detached++;
      this.#notifyDisconnect(targetPeerId);
      return false;
    }
  }

  detach(peerId) {
    const removed = this.links.delete(peerId);
    if (removed) {
      this._stats.detached++;
      this.#notifyDisconnect(peerId);
    }
    return removed;
  }

  detachAll() {
    const keys = [...this.links.keys()];
    this.links.clear();
    this._stats.detached += keys.length;
    for (const k of keys) this.#notifyDisconnect(k);
    return keys.length;
  }

  stats() {
    return {
      localPeerId: this.localPeerId,
      attachedPeers: [...this.links.keys()],
      ...this._stats
    };
  }
}
