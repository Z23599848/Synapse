import {assertValidPeerId, isNoOp} from '../../src/consensus/ballot.mjs';
import {
  applyLeaseLog,
  LEASE_OPS,
  leaseKey,
  validateLeaseCommand
} from '../../src/consensus/lease-coordinator.mjs';
import {assertAuthorizedWorkerLease} from '../p3-r12/leased-shard.mjs';

export const QUARANTINE_OP = 'WORKER_QUARANTINE';

const ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

function assertIdString(value, label) {
  if (typeof value !== 'string' || !ID_RE.test(value)) {
    throw new TypeError(`Invalid ${label}`);
  }
}

/**
 * Validate and normalize a WORKER_QUARANTINE replicated state-machine command.
 */
export function validateQuarantineCommand(cmd) {
  if (!cmd || typeof cmd !== 'object' || Array.isArray(cmd)) {
    throw new TypeError('Quarantine command must be a plain object');
  }
  if (cmd.op !== QUARANTINE_OP) {
    throw new Error(`Unsupported quarantine op: ${String(cmd.op)}`);
  }
  assertValidPeerId(cmd.workerId, 'workerId');
  assertValidPeerId(cmd.verifierId, 'verifierId');
  if (cmd.workerId === cmd.verifierId) {
    throw new Error('verifierId must differ from quarantined workerId');
  }
  assertIdString(cmd.jobId, 'jobId');
  assertIdString(cmd.shardId, 'shardId');

  if (!Number.isSafeInteger(cmd.leaseEpoch) || cmd.leaseEpoch < 1) {
    throw new RangeError('leaseEpoch must be a positive safe integer');
  }
  if (!Number.isSafeInteger(cmd.pos) || cmd.pos < 0 || cmd.pos > 1024) {
    throw new RangeError('pos out of bounds [0, 1024]');
  }
  if (typeof cmd.evidenceHash !== 'string' || !SHA256_HEX_RE.test(cmd.evidenceHash)) {
    throw new TypeError('evidenceHash must be a 64-char lowercase hex SHA-256 digest');
  }
  if (typeof cmd.reason !== 'string' || cmd.reason.length === 0 || cmd.reason.length > 128) {
    throw new TypeError('reason must be a non-empty string (<= 128 chars)');
  }
  if (typeof cmd.maxAbsDiff !== 'number' || (Number.isNaN(cmd.maxAbsDiff) ? false : cmd.maxAbsDiff < 0)) {
    throw new RangeError('maxAbsDiff must be a non-negative number');
  }
  if (!Number.isFinite(cmd.maxAbsDiff) && cmd.reason !== 'non-finite-activation') {
    throw new RangeError('maxAbsDiff must be finite unless reason is non-finite-activation');
  }
  if (!Number.isSafeInteger(cmd.issuedAt) || cmd.issuedAt < 0) {
    throw new RangeError('issuedAt must be a non-negative safe integer');
  }

  return {
    op: QUARANTINE_OP,
    workerId: cmd.workerId,
    verifierId: cmd.verifierId,
    jobId: cmd.jobId,
    shardId: cmd.shardId,
    leaseEpoch: cmd.leaseEpoch,
    pos: cmd.pos,
    evidenceHash: cmd.evidenceHash,
    reason: cmd.reason,
    maxAbsDiff: cmd.maxAbsDiff,
    issuedAt: cmd.issuedAt
  };
}

/**
 * Deterministic replicated log reducer combining compute leases (via `applyLeaseLog`)
 * with worker quarantine commands (`WORKER_QUARANTINE`).
 *
 * Guarantees:
 * - Quarantine revokes any currently active leases held by `workerId`.
 * - Subsequent `LEASE_ACQUIRE`, `LEASE_RENEW`, and `LEASE_COMPLETE` commands for a
 *   quarantined `workerId` fail closed with `{applied: false, reason: 'worker-quarantined'}`.
 */
export function applyQuarantinedLeaseLog(committedEntries) {
  if (!Array.isArray(committedEntries)) {
    throw new TypeError('committedEntries must be an array');
  }

  const acceptedLeaseEntries = [];
  const quarantined = new Map();
  const outcomes = new Map();
  let leases = new Map();

  for (const entry of committedEntries) {
    if (!entry || entry.isNoOp || isNoOp(entry.value)) {
      continue;
    }
    const rawCmd = entry.value;
    if (rawCmd?.op === QUARANTINE_OP) {
      const cmd = validateQuarantineCommand(rawCmd);
      if (quarantined.has(cmd.workerId)) {
        outcomes.set(entry.slot, {
          applied: false,
          reason: 'already-quarantined',
          workerId: cmd.workerId,
          quarantine: quarantined.get(cmd.workerId)
        });
        continue;
      }

      const revokedKeys = [];
      for (const [key, lease] of leases.entries()) {
        if (lease.status === 'active' && lease.owner === cmd.workerId) {
          revokedKeys.push(key);
          acceptedLeaseEntries.push({
            slot: `q-${entry.slot}-${key}`,
            isNoOp: false,
            value: {
              op: 'LEASE_REVOKE',
              jobId: lease.jobId,
              shardId: lease.shardId,
              workerId: cmd.workerId,
              leaseEpoch: lease.epoch,
              reason: 'worker-quarantined'
            }
          });
        }
      }
      if (revokedKeys.length > 0) {
        leases = applyLeaseLog(acceptedLeaseEntries).leases;
      }

      const record = {
        ...cmd,
        slot: entry.slot,
        revokedKeys
      };
      quarantined.set(cmd.workerId, record);
      outcomes.set(entry.slot, {
        applied: true,
        reason: 'quarantined',
        workerId: cmd.workerId,
        revokedKeys,
        quarantine: record
      });
      continue;
    }

    if (!LEASE_OPS.includes(rawCmd?.op)) {
      throw new Error(`Unsupported command op: ${String(rawCmd?.op)}`);
    }
    const cmd = validateLeaseCommand(rawCmd);
    const key = leaseKey(cmd.jobId, cmd.shardId);

    if (cmd.op !== 'LEASE_REVOKE' && quarantined.has(cmd.workerId)) {
      outcomes.set(entry.slot, {
        applied: false,
        reason: 'worker-quarantined',
        key,
        workerId: cmd.workerId,
        lease: leases.get(key) ?? null
      });
      continue;
    }

    acceptedLeaseEntries.push({
      slot: entry.slot,
      isNoOp: false,
      value: cmd
    });
    const res = applyLeaseLog(acceptedLeaseEntries);
    leases = res.leases;
    outcomes.set(entry.slot, res.outcomes.get(entry.slot));
  }

  return {leases, quarantined, outcomes};
}

/**
 * Replicated lease + worker quarantine coordinator backed by MultiPaxosNode.
 */
export class QuarantineLeaseCoordinator {
  constructor({node}) {
    if (!node || typeof node.propose !== 'function' || typeof node.committedLog !== 'function') {
      throw new TypeError('MultiPaxosNode required');
    }
    this.node = node;
  }

  replay() {
    return applyQuarantinedLeaseLog(this.node.committedLog({includeNoOp: true}));
  }

  getLease(jobId, shardId) {
    const {leases} = this.replay();
    return leases.get(leaseKey(jobId, shardId)) ?? null;
  }

  getQuarantine(workerId) {
    assertValidPeerId(workerId, 'workerId');
    const {quarantined} = this.replay();
    return quarantined.get(workerId) ?? null;
  }

  isQuarantined(workerId) {
    return this.getQuarantine(workerId) !== null;
  }

  listQuarantined() {
    const {quarantined} = this.replay();
    return [...quarantined.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([, v]) => v);
  }

  snapshot() {
    const {leases, quarantined} = this.replay();
    return {
      leases: [...leases.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([, v]) => v),
      quarantined: [...quarantined.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([, v]) => v)
    };
  }

  async #proposeLeaseCmd(cmd) {
    const valid = validateLeaseCommand(cmd);
    const {slot} = await this.node.propose(valid);
    const {leases, outcomes} = this.replay();
    const outcome = outcomes.get(slot) ?? {
      applied: false,
      reason: 'unknown-outcome',
      key: leaseKey(valid.jobId, valid.shardId)
    };
    return {
      slot,
      ...outcome,
      lease: leases.get(leaseKey(valid.jobId, valid.shardId)) ?? outcome.lease ?? null
    };
  }

  async acquireLease({jobId, shardId, workerId, leaseEpoch, modelHash, ttlMs = 30000, issuedAt = Date.now()}) {
    return this.#proposeLeaseCmd({
      op: 'LEASE_ACQUIRE',
      jobId,
      shardId,
      workerId,
      leaseEpoch,
      modelHash,
      ttlMs,
      issuedAt
    });
  }

  async renewLease({jobId, shardId, workerId, leaseEpoch, ttlMs = 30000, issuedAt = Date.now()}) {
    return this.#proposeLeaseCmd({
      op: 'LEASE_RENEW',
      jobId,
      shardId,
      workerId,
      leaseEpoch,
      ttlMs,
      issuedAt
    });
  }

  async completeLease({jobId, shardId, workerId, leaseEpoch, resultHash}) {
    return this.#proposeLeaseCmd({
      op: 'LEASE_COMPLETE',
      jobId,
      shardId,
      workerId,
      leaseEpoch,
      resultHash
    });
  }

  async revokeLease({jobId, shardId, workerId, leaseEpoch, reason = 'manual-revoke'}) {
    return this.#proposeLeaseCmd({
      op: 'LEASE_REVOKE',
      jobId,
      shardId,
      workerId,
      leaseEpoch,
      reason
    });
  }

  async quarantineWorker({
    workerId,
    verifierId,
    jobId,
    shardId,
    leaseEpoch,
    pos,
    evidenceHash,
    reason = 'activation-divergence',
    maxAbsDiff,
    issuedAt = Date.now()
  }) {
    const valid = validateQuarantineCommand({
      op: QUARANTINE_OP,
      workerId,
      verifierId,
      jobId,
      shardId,
      leaseEpoch,
      pos,
      evidenceHash,
      reason,
      maxAbsDiff,
      issuedAt
    });
    const {slot} = await this.node.propose(valid);
    const {quarantined, outcomes} = this.replay();
    const outcome = outcomes.get(slot) ?? {
      applied: false,
      reason: 'unknown-outcome',
      workerId: valid.workerId
    };
    return {
      slot,
      ...outcome,
      quarantine: quarantined.get(valid.workerId) ?? outcome.quarantine ?? null
    };
  }
}

/**
 * Authorize worker shard execution only if the worker is NOT quarantined
 * and currently holds the active lease for `(jobId, shardId)` at `leaseEpoch`.
 */
export function assertAuthorizedQuarantinedLease(coordinator, {jobId, shardId, workerId, leaseEpoch}) {
  assertValidPeerId(workerId, 'workerId');
  if (typeof coordinator?.isQuarantined === 'function' && coordinator.isQuarantined(workerId)) {
    throw new Error(`worker-quarantined: ${workerId}`);
  }
  return assertAuthorizedWorkerLease(coordinator, {jobId, shardId, workerId, leaseEpoch});
}
