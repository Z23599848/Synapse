// SEC-002: fail-closed job guard. Jobs are data only: a frame names an allowlisted kernel and an
// allowlisted model hash; it can never carry code, URLs or arbitrary fields. Frames are size-bounded,
// rate-limited per peer, and memory reservations are capped globally.
import {decode64} from '../identity/identity.mjs';

export const GUARD_DEFAULTS = Object.freeze({
  maxFrameBytes: 65536,
  frameOverheadBytes: 256,
  maxTotalReservedBytes: 98304,
  minDeadlineMs: 50,
  maxDeadlineMs: 120000,
  rate: Object.freeze({capacity: 8, refillPerSec: 4, maxPeers: 128, maxStrikes: 5, banMs: 30000})
});

export const GUARD_REASONS = Object.freeze([
  'invalid-peer',
  'peer-banned',
  'rate-limited',
  'rate-table-full',
  'frame-too-large',
  'malformed-json',
  'forbidden-key',
  'invalid-envelope',
  'kernel-not-allowed',
  'model-not-allowed',
  'input-too-large',
  'allocation-cap',
  'duplicate-job',
  'internal-error'
]);

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const ENVELOPE_KEYS = ['v', 'jobId', 'shardId', 'kernel', 'modelHash', 'inputB64', 'deadlineMs'];
const JOB_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const SHARD_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const KERNEL_RE = /^[a-z][a-z0-9-]{0,31}$/;
const HASH_RE = /^[a-f0-9]{64}$/;
const B64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const MAX_DEPTH = 2;
const MAX_KEYS = 16;

class GuardReject extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

export function decodedBase64Length(s) {
  if (typeof s !== 'string' || s.length % 4 !== 0 || !B64_RE.test(s)) return -1;
  const pad = s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0;
  return (s.length / 4) * 3 - pad;
}

export function decodeBase64(s) {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function scanSafe(value, depth) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new GuardReject('invalid-envelope');
    return;
  }
  if (typeof value !== 'object' || Array.isArray(value) || depth > MAX_DEPTH) {
    throw new GuardReject('invalid-envelope');
  }
  const keys = Object.keys(value);
  if (keys.length > MAX_KEYS) throw new GuardReject('invalid-envelope');
  for (const k of keys) {
    if (FORBIDDEN_KEYS.has(k)) throw new GuardReject('forbidden-key');
    scanSafe(value[k], depth + 1);
  }
}

// Per-peer token buckets with a bounded table, strike counting and temporary bans. Fails closed when full.
export class PeerRateLimiter {
  constructor({capacity, refillPerSec, maxPeers, maxStrikes, banMs, now = () => Date.now()} = GUARD_DEFAULTS.rate) {
    this.capacity = capacity;
    this.refillPerSec = refillPerSec;
    this.maxPeers = maxPeers;
    this.maxStrikes = maxStrikes;
    this.banMs = banMs;
    this._now = now;
    this._peers = new Map();
  }

  _purgeIdle(t) {
    for (const [id, b] of this._peers) {
      const refilled = Math.min(this.capacity, b.tokens + ((t - b.at) / 1000) * this.refillPerSec);
      if (refilled >= this.capacity && b.bannedUntil <= t && b.strikes === 0) this._peers.delete(id);
    }
  }

  take(peerId) {
    const t = this._now();
    let b = this._peers.get(peerId);
    if (!b) {
      if (this._peers.size >= this.maxPeers) this._purgeIdle(t);
      if (this._peers.size >= this.maxPeers) return 'rate-table-full';
      b = {tokens: this.capacity, at: t, strikes: 0, bannedUntil: 0};
      this._peers.set(peerId, b);
    }
    if (b.bannedUntil > t) return 'peer-banned';
    b.tokens = Math.min(this.capacity, b.tokens + ((t - b.at) / 1000) * this.refillPerSec);
    b.at = t;
    if (b.tokens < 1) return 'rate-limited';
    b.tokens -= 1;
    return null;
  }

  strike(peerId) {
    const b = this._peers.get(peerId);
    if (!b) return;
    b.strikes++;
    if (b.strikes >= this.maxStrikes) {
      b.bannedUntil = this._now() + this.banMs;
      b.strikes = 0;
    }
  }

  get size() {
    return this._peers.size;
  }
}

// Global cap on bytes reserved by in-flight jobs.
export class AllocationLedger {
  constructor(maxTotalBytes) {
    this.maxTotalBytes = maxTotalBytes;
    this._reserved = new Map();
    this._total = 0;
  }

  reserve(jobId, bytes) {
    if (this._reserved.has(jobId)) throw new GuardReject('duplicate-job');
    if (!Number.isSafeInteger(bytes) || bytes < 0 || this._total + bytes > this.maxTotalBytes) {
      throw new GuardReject('allocation-cap');
    }
    this._reserved.set(jobId, bytes);
    this._total += bytes;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this._total -= this._reserved.get(jobId) ?? 0;
      this._reserved.delete(jobId);
    };
  }

  get totalReserved() {
    return this._total;
  }

  get count() {
    return this._reserved.size;
  }
}

export class JobGuard {
  constructor({kernels, models, limits = {}, now = () => Date.now()} = {}) {
    if (!kernels || typeof kernels !== 'object' || Object.keys(kernels).length === 0) {
      throw new TypeError('Kernel allowlist required');
    }
    this.kernels = new Map();
    for (const [name, spec] of Object.entries(kernels)) {
      if (!KERNEL_RE.test(name) || !spec || !Number.isSafeInteger(spec.maxInputBytes) || spec.maxInputBytes < 0) {
        throw new TypeError(`Invalid kernel allowlist entry: ${name}`);
      }
      this.kernels.set(name, {maxInputBytes: spec.maxInputBytes});
    }
    if (!Array.isArray(models) || models.length === 0 || !models.every((m) => typeof m === 'string' && HASH_RE.test(m))) {
      throw new TypeError('Model hash allowlist required');
    }
    this.models = new Set(models);
    this.limits = {...GUARD_DEFAULTS, ...limits, rate: {...GUARD_DEFAULTS.rate, ...(limits.rate ?? {})}};
    this.limiter = new PeerRateLimiter({...this.limits.rate, now});
    this.ledger = new AllocationLedger(this.limits.maxTotalReservedBytes);
    this.stats = {accepted: 0, rejected: {}};
  }

  _fail(reason) {
    this.stats.rejected[reason] = (this.stats.rejected[reason] ?? 0) + 1;
    return {ok: false, reason};
  }

  // Never throws; returns {ok:false, reason} or {ok:true, job, release}.
  inspect(peerId, frame) {
    try {
      assertValidPeerIdSafe(peerId);
    } catch {
      return this._fail('invalid-peer');
    }
    const limited = this.limiter.take(peerId);
    if (limited) return this._fail(limited);

    try {
      const job = this._parse(frame);
      const release = this.ledger.reserve(job.jobId, job.input.length + this.limits.frameOverheadBytes);
      this.stats.accepted++;
      return {ok: true, job, release};
    } catch (err) {
      const reason = err instanceof GuardReject && GUARD_REASONS.includes(err.reason) ? err.reason : 'internal-error';
      if (reason !== 'allocation-cap' && reason !== 'duplicate-job') this.limiter.strike(peerId);
      return this._fail(reason);
    }
  }

  _parse(frame) {
    if (typeof frame !== 'string') throw new GuardReject('malformed-json');
    if (frame.length > this.limits.maxFrameBytes) throw new GuardReject('frame-too-large');
    if (new TextEncoder().encode(frame).length > this.limits.maxFrameBytes) throw new GuardReject('frame-too-large');
    let value;
    try {
      value = JSON.parse(frame);
    } catch {
      throw new GuardReject('malformed-json');
    }
    scanSafe(value, 0);
    if (value === null || typeof value !== 'object') throw new GuardReject('invalid-envelope');
    const keys = Object.keys(value);
    if (keys.length !== ENVELOPE_KEYS.length || !ENVELOPE_KEYS.every((k) => Object.hasOwn(value, k))) {
      throw new GuardReject('invalid-envelope');
    }
    if (
      value.v !== 1 ||
      typeof value.jobId !== 'string' || !JOB_ID_RE.test(value.jobId) ||
      typeof value.shardId !== 'string' || !SHARD_RE.test(value.shardId) ||
      typeof value.kernel !== 'string' || typeof value.modelHash !== 'string' ||
      typeof value.inputB64 !== 'string' ||
      !Number.isSafeInteger(value.deadlineMs) ||
      value.deadlineMs < this.limits.minDeadlineMs || value.deadlineMs > this.limits.maxDeadlineMs
    ) {
      throw new GuardReject('invalid-envelope');
    }
    const spec = this.kernels.get(value.kernel);
    if (!spec) throw new GuardReject('kernel-not-allowed');
    if (!this.models.has(value.modelHash)) throw new GuardReject('model-not-allowed');
    const len = decodedBase64Length(value.inputB64);
    if (len < 0) throw new GuardReject('invalid-envelope');
    if (len > spec.maxInputBytes) throw new GuardReject('input-too-large');
    return {
      jobId: value.jobId,
      shardId: value.shardId,
      kernel: value.kernel,
      modelHash: value.modelHash,
      deadlineMs: value.deadlineMs,
      input: decodeBase64(value.inputB64)
    };
  }
}

// A Synapse PeerId is the base64url SHA-256 of the peer's public key (32 bytes).
function assertValidPeerIdSafe(peerId) {
  if (typeof peerId !== 'string') throw new TypeError('Invalid peerId');
  return decode64(peerId, 32);
}
