// Deterministic replicated compute job lease coordinator over Multi-Paxos.
// Pure ESM, zero external dependencies.
import {assertValidPeerId, isNoOp} from './ballot.mjs';

export const LEASE_OPS = Object.freeze([
  'LEASE_ACQUIRE',
  'LEASE_RENEW',
  'LEASE_COMPLETE',
  'LEASE_REVOKE'
]);
export const MIN_TTL_MS = 50;
export const MAX_TTL_MS = 300000;
export const MAX_LEASES = 64;

const ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const SHARD_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const HASH_RE = /^[a-f0-9]{16,64}$/;
const REASON_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function assertRegex(val, re, label) {
  if (typeof val !== 'string' || !re.test(val)) {
    throw new TypeError(`Invalid ${label}`);
  }
  return val;
}

function assertExactKeys(obj, expectedKeys, label) {
  const keys = Object.keys(obj);
  for (const k of keys) {
    if (FORBIDDEN_KEYS.has(k)) throw new TypeError(`Forbidden key: ${k}`);
  }
  if (keys.length !== expectedKeys.length) {
    throw new TypeError(`Unexpected ${label} fields`);
  }
  for (const k of expectedKeys) {
    if (!Object.hasOwn(obj, k)) throw new TypeError(`Missing ${label} field: ${k}`);
  }
}

export function leaseKey(jobId, shardId) {
  return `${assertRegex(jobId, ID_RE, 'jobId')}::${assertRegex(shardId, SHARD_RE, 'shardId')}`;
}

export function validateLeaseCommand(cmd) {
  if (!cmd || typeof cmd !== 'object' || Array.isArray(cmd)) {
    throw new TypeError('Lease command must be an object');
  }
  if (!LEASE_OPS.includes(cmd.op)) {
    throw new TypeError('Unsupported lease operation');
  }
  const jobId = assertRegex(cmd.jobId, ID_RE, 'jobId');
  const shardId = assertRegex(cmd.shardId, SHARD_RE, 'shardId');
  const workerId = assertValidPeerId(cmd.workerId, 'workerId');
  if (!Number.isSafeInteger(cmd.leaseEpoch) || cmd.leaseEpoch < 1) {
    throw new RangeError('Invalid leaseEpoch');
  }

  switch (cmd.op) {
    case 'LEASE_ACQUIRE': {
      assertExactKeys(
        cmd,
        ['op', 'jobId', 'shardId', 'workerId', 'leaseEpoch', 'modelHash', 'ttlMs', 'issuedAt'],
        'LEASE_ACQUIRE'
      );
      const modelHash = assertRegex(cmd.modelHash, HASH_RE, 'modelHash');
      if (!Number.isSafeInteger(cmd.ttlMs) || cmd.ttlMs < MIN_TTL_MS || cmd.ttlMs > MAX_TTL_MS) {
        throw new RangeError('Invalid ttlMs');
      }
      if (!Number.isSafeInteger(cmd.issuedAt) || cmd.issuedAt < 0) {
        throw new RangeError('Invalid issuedAt');
      }
      return {
        op: 'LEASE_ACQUIRE',
        jobId,
        shardId,
        workerId,
        leaseEpoch: cmd.leaseEpoch,
        modelHash,
        ttlMs: cmd.ttlMs,
        issuedAt: cmd.issuedAt
      };
    }
    case 'LEASE_RENEW': {
      assertExactKeys(
        cmd,
        ['op', 'jobId', 'shardId', 'workerId', 'leaseEpoch', 'ttlMs', 'issuedAt'],
        'LEASE_RENEW'
      );
      if (!Number.isSafeInteger(cmd.ttlMs) || cmd.ttlMs < MIN_TTL_MS || cmd.ttlMs > MAX_TTL_MS) {
        throw new RangeError('Invalid ttlMs');
      }
      if (!Number.isSafeInteger(cmd.issuedAt) || cmd.issuedAt < 0) {
        throw new RangeError('Invalid issuedAt');
      }
      return {
        op: 'LEASE_RENEW',
        jobId,
        shardId,
        workerId,
        leaseEpoch: cmd.leaseEpoch,
        ttlMs: cmd.ttlMs,
        issuedAt: cmd.issuedAt
      };
    }
    case 'LEASE_COMPLETE': {
      assertExactKeys(
        cmd,
        ['op', 'jobId', 'shardId', 'workerId', 'leaseEpoch', 'resultHash'],
        'LEASE_COMPLETE'
      );
      const resultHash = assertRegex(cmd.resultHash, HASH_RE, 'resultHash');
      return {
        op: 'LEASE_COMPLETE',
        jobId,
        shardId,
        workerId,
        leaseEpoch: cmd.leaseEpoch,
        resultHash
      };
    }
    case 'LEASE_REVOKE': {
      assertExactKeys(
        cmd,
        ['op', 'jobId', 'shardId', 'workerId', 'leaseEpoch', 'reason'],
        'LEASE_REVOKE'
      );
      const reason = assertRegex(cmd.reason, REASON_RE, 'reason');
      return {
        op: 'LEASE_REVOKE',
        jobId,
        shardId,
        workerId,
        leaseEpoch: cmd.leaseEpoch,
        reason
      };
    }
  }
}

export function applyLeaseLog(committedEntries) {
  const leases = new Map();
  const outcomes = new Map();

  for (const entry of committedEntries) {
    if (entry?.isNoOp || isNoOp(entry?.value)) continue;
    let cmd;
    try {
      cmd = validateLeaseCommand(entry.value);
    } catch {
      outcomes.set(entry.slot, {applied: false, reason: 'invalid-lease-command', key: null});
      continue;
    }

    const key = leaseKey(cmd.jobId, cmd.shardId);
    const existing = leases.get(key) ?? null;

    if (cmd.op === 'LEASE_ACQUIRE') {
      if (!existing) {
        if (leases.size >= MAX_LEASES) {
          outcomes.set(entry.slot, {applied: false, reason: 'lease-capacity-exceeded', key});
          continue;
        }
        leases.set(key, {
          jobId: cmd.jobId,
          shardId: cmd.shardId,
          key,
          owner: cmd.workerId,
          epoch: cmd.leaseEpoch,
          modelHash: cmd.modelHash,
          issuedAt: cmd.issuedAt,
          ttlMs: cmd.ttlMs,
          expiresAt: cmd.issuedAt + cmd.ttlMs,
          status: 'active',
          acquiredSlot: entry.slot,
          lastSlot: entry.slot,
          resultHash: null,
          revokeReason: null
        });
        outcomes.set(entry.slot, {applied: true, reason: 'acquired', key});
        continue;
      }

      if (existing.status === 'completed') {
        outcomes.set(entry.slot, {applied: false, reason: 'lease-already-completed', key});
        continue;
      }
      if (cmd.leaseEpoch <= existing.epoch) {
        outcomes.set(entry.slot, {applied: false, reason: 'stale-epoch', key});
        continue;
      }
      if (existing.status === 'active' && cmd.issuedAt < existing.expiresAt) {
        outcomes.set(entry.slot, {applied: false, reason: 'lease-active-conflict', key});
        continue;
      }

      leases.set(key, {
        jobId: cmd.jobId,
        shardId: cmd.shardId,
        key,
        owner: cmd.workerId,
        epoch: cmd.leaseEpoch,
        modelHash: cmd.modelHash,
        issuedAt: cmd.issuedAt,
        ttlMs: cmd.ttlMs,
        expiresAt: cmd.issuedAt + cmd.ttlMs,
        status: 'active',
        acquiredSlot: entry.slot,
        lastSlot: entry.slot,
        resultHash: null,
        revokeReason: null
      });
      outcomes.set(entry.slot, {applied: true, reason: 'reassigned', key});
      continue;
    }

    if (!existing) {
      outcomes.set(entry.slot, {applied: false, reason: 'lease-not-found', key});
      continue;
    }
    if (existing.status !== 'active') {
      outcomes.set(entry.slot, {applied: false, reason: 'lease-not-active', key});
      continue;
    }
    if (cmd.leaseEpoch !== existing.epoch) {
      outcomes.set(entry.slot, {applied: false, reason: 'stale-epoch', key});
      continue;
    }

    if (cmd.op === 'LEASE_RENEW') {
      if (existing.owner !== cmd.workerId) {
        outcomes.set(entry.slot, {applied: false, reason: 'owner-mismatch', key});
        continue;
      }
      if (cmd.issuedAt < existing.issuedAt || cmd.issuedAt >= existing.expiresAt) {
        outcomes.set(entry.slot, {applied: false, reason: 'lease-expired-or-regressing', key});
        continue;
      }
      leases.set(key, {
        ...existing,
        issuedAt: cmd.issuedAt,
        ttlMs: cmd.ttlMs,
        expiresAt: cmd.issuedAt + cmd.ttlMs,
        lastSlot: entry.slot
      });
      outcomes.set(entry.slot, {applied: true, reason: 'renewed', key});
      continue;
    }

    if (cmd.op === 'LEASE_REVOKE') {
      leases.set(key, {
        ...existing,
        status: 'revoked',
        revokeReason: cmd.reason,
        lastSlot: entry.slot
      });
      outcomes.set(entry.slot, {applied: true, reason: 'revoked', key});
      continue;
    }

    if (cmd.op === 'LEASE_COMPLETE') {
      if (existing.owner !== cmd.workerId) {
        outcomes.set(entry.slot, {applied: false, reason: 'owner-mismatch', key});
        continue;
      }
      leases.set(key, {
        ...existing,
        status: 'completed',
        resultHash: cmd.resultHash,
        lastSlot: entry.slot
      });
      outcomes.set(entry.slot, {applied: true, reason: 'completed', key});
    }
  }

  return {leases, outcomes};
}

export class ComputeLeaseCoordinator {
  constructor({node} = {}) {
    if (!node || typeof node.propose !== 'function' || typeof node.committedLog !== 'function') {
      throw new TypeError('MultiPaxosNode instance required');
    }
    this.node = node;
  }

  _recompute() {
    const entries = this.node.committedLog({includeNoOp: false});
    return {entries, ...applyLeaseLog(entries)};
  }

  async submit(command, {signal} = {}) {
    const clean = validateLeaseCommand(command);
    const committed = await this.node.propose(clean, {signal});
    const {leases, outcomes} = this._recompute();
    const outcome = outcomes.get(committed.slot) ?? {applied: false, reason: 'unknown', key: null};
    const lease = outcome.key ? (leases.get(outcome.key) ?? null) : null;
    return {
      slot: committed.slot,
      committed: true,
      applied: outcome.applied,
      reason: outcome.reason,
      lease: lease ? {...lease} : null
    };
  }

  acquireLease(params, opts) {
    return this.submit({op: 'LEASE_ACQUIRE', ...params}, opts);
  }

  renewLease(params, opts) {
    return this.submit({op: 'LEASE_RENEW', ...params}, opts);
  }

  revokeLease(params, opts) {
    return this.submit({op: 'LEASE_REVOKE', ...params}, opts);
  }

  completeLease(params, opts) {
    return this.submit({op: 'LEASE_COMPLETE', ...params}, opts);
  }

  getLease(jobId, shardId) {
    const key = leaseKey(jobId, shardId);
    const {leases} = this._recompute();
    const l = leases.get(key);
    return l ? {...l} : null;
  }

  snapshot() {
    const {entries, leases} = this._recompute();
    const sorted = [...leases.values()]
      .sort((a, b) => a.key.localeCompare(b.key))
      .map((l) => ({...l}));
    return {
      committedCount: entries.length,
      leases: sorted
    };
  }
}
