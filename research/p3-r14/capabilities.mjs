import {assertValidPeerId, isNoOp} from '../../src/consensus/ballot.mjs';
import {LEASE_OPS, leaseKey, validateLeaseCommand} from '../../src/consensus/lease-coordinator.mjs';
import {
  applyQuarantinedLeaseLog,
  assertAuthorizedQuarantinedLease,
  QUARANTINE_OP,
  validateQuarantineCommand
} from '../p3-r13/quarantine.mjs';

export const CAPABILITY_OP = 'CAPABILITY_ADVERTISE';
export const PAUSE_OP = 'WORKER_PAUSE';
export const FOREGROUND_STATES = Object.freeze(['idle', 'background', 'foreground-busy']);
export const MIN_GPU_BYTES = 65536;
export const MAX_GPU_BYTES = 1073741824;

function assertBoundedLabel(value, label, {allowEmpty = false, maxLen = 64} = {}) {
  if (typeof value !== 'string' || (!allowEmpty && value.length === 0) || value.length > maxLen) {
    throw new TypeError(`${label} must be a string (len <= ${maxLen})`);
  }
  if (/[\r\n\0]/.test(value)) {
    throw new TypeError(`${label} contains control characters`);
  }
}

/**
 * Validate and normalize a CMP-001/CMP-002 CAPABILITY_ADVERTISE command.
 */
export function validateCapabilityCommand(cmd) {
  if (!cmd || typeof cmd !== 'object' || Array.isArray(cmd)) {
    throw new TypeError('Capability command must be a plain object');
  }
  if (cmd.op !== CAPABILITY_OP) {
    throw new Error(`Unsupported capability op: ${String(cmd.op)}`);
  }
  assertValidPeerId(cmd.workerId, 'workerId');
  if (cmd.consent !== true) {
    throw new Error('explicit worker consent (consent === true) required to advertise capability');
  }
  if (!FOREGROUND_STATES.includes(cmd.foregroundState)) {
    throw new TypeError(`Invalid foregroundState: ${String(cmd.foregroundState)}`);
  }
  if (!Number.isSafeInteger(cmd.maxGpuBytes) || cmd.maxGpuBytes < MIN_GPU_BYTES || cmd.maxGpuBytes > MAX_GPU_BYTES) {
    throw new RangeError(`maxGpuBytes out of bounds [${MIN_GPU_BYTES}, ${MAX_GPU_BYTES}]`);
  }
  if (!Number.isSafeInteger(cmd.maxSeq) || cmd.maxSeq < 1 || cmd.maxSeq > 4096) {
    throw new RangeError('maxSeq out of bounds [1, 4096]');
  }
  if (typeof cmd.measuredTokenMs !== 'number' || !Number.isFinite(cmd.measuredTokenMs) || cmd.measuredTokenMs <= 0 || cmd.measuredTokenMs > 60000) {
    throw new RangeError('measuredTokenMs must be finite in (0, 60000]');
  }
  if (typeof cmd.rttMs !== 'number' || !Number.isFinite(cmd.rttMs) || cmd.rttMs < 0 || cmd.rttMs > 10000) {
    throw new RangeError('rttMs must be finite in [0, 10000]');
  }
  assertBoundedLabel(cmd.adapterVendor ?? '', 'adapterVendor', {allowEmpty: true, maxLen: 64});
  assertBoundedLabel(cmd.adapterArchitecture ?? '', 'adapterArchitecture', {allowEmpty: true, maxLen: 64});
  if (typeof cmd.isFallbackAdapter !== 'boolean') {
    throw new TypeError('isFallbackAdapter must be a boolean');
  }
  if (!Number.isSafeInteger(cmd.epoch) || cmd.epoch < 1) {
    throw new RangeError('epoch must be a positive safe integer');
  }
  if (!Number.isSafeInteger(cmd.advertisedAt) || cmd.advertisedAt < 0) {
    throw new RangeError('advertisedAt must be a non-negative safe integer');
  }

  return {
    op: CAPABILITY_OP,
    workerId: cmd.workerId,
    consent: true,
    foregroundState: cmd.foregroundState,
    maxGpuBytes: cmd.maxGpuBytes,
    maxSeq: cmd.maxSeq,
    measuredTokenMs: cmd.measuredTokenMs,
    rttMs: cmd.rttMs,
    adapterVendor: cmd.adapterVendor ?? '',
    adapterArchitecture: cmd.adapterArchitecture ?? '',
    isFallbackAdapter: cmd.isFallbackAdapter,
    epoch: cmd.epoch,
    advertisedAt: cmd.advertisedAt
  };
}

/**
 * Validate and normalize a CMP-001 WORKER_PAUSE command.
 */
export function validatePauseCommand(cmd) {
  if (!cmd || typeof cmd !== 'object' || Array.isArray(cmd)) {
    throw new TypeError('Pause command must be a plain object');
  }
  if (cmd.op !== PAUSE_OP) {
    throw new Error(`Unsupported pause op: ${String(cmd.op)}`);
  }
  assertValidPeerId(cmd.workerId, 'workerId');
  if (typeof cmd.paused !== 'boolean') {
    throw new TypeError('paused must be a boolean');
  }
  assertBoundedLabel(cmd.reason, 'reason', {allowEmpty: false, maxLen: 128});
  if (!Number.isSafeInteger(cmd.epoch) || cmd.epoch < 1) {
    throw new RangeError('epoch must be a positive safe integer');
  }
  if (!Number.isSafeInteger(cmd.updatedAt) || cmd.updatedAt < 0) {
    throw new RangeError('updatedAt must be a non-negative safe integer');
  }

  return {
    op: PAUSE_OP,
    workerId: cmd.workerId,
    paused: cmd.paused,
    reason: cmd.reason,
    epoch: cmd.epoch,
    updatedAt: cmd.updatedAt
  };
}

/**
 * Deterministic replicated log reducer unifying:
 * - Compute leases (`LEASE_*`)
 * - Worker quarantine (`WORKER_QUARANTINE` via P3-R13 `applyQuarantinedLeaseLog`)
 * - Consent-gated capability advertisements (`CAPABILITY_ADVERTISE`)
 * - Dynamic user pause/resume and foreground admission gates (`WORKER_PAUSE`, `foreground-busy`)
 */
export function applyAdaptiveClusterLog(committedEntries) {
  if (!Array.isArray(committedEntries)) {
    throw new TypeError('committedEntries must be an array');
  }

  const quarantineAndLeaseEntries = [];
  const capabilities = new Map();
  const pausedWorkers = new Map();
  const outcomes = new Map();
  let qlState = {leases: new Map(), quarantined: new Map(), outcomes: new Map()};

  for (const entry of committedEntries) {
    if (!entry || entry.isNoOp || isNoOp(entry.value)) {
      continue;
    }
    const rawCmd = entry.value;

    if (rawCmd?.op === CAPABILITY_OP) {
      const cmd = validateCapabilityCommand(rawCmd);
      if (qlState.quarantined.has(cmd.workerId)) {
        outcomes.set(entry.slot, {
          applied: false,
          reason: 'worker-quarantined',
          workerId: cmd.workerId
        });
        continue;
      }
      const existing = capabilities.get(cmd.workerId);
      if (existing && existing.epoch >= cmd.epoch) {
        outcomes.set(entry.slot, {
          applied: false,
          reason: 'stale-capability-epoch',
          workerId: cmd.workerId,
          capability: existing
        });
        continue;
      }
      const record = {...cmd, slot: entry.slot};
      capabilities.set(cmd.workerId, record);
      outcomes.set(entry.slot, {
        applied: true,
        reason: 'advertised',
        workerId: cmd.workerId,
        capability: record
      });
      continue;
    }

    if (rawCmd?.op === PAUSE_OP) {
      const cmd = validatePauseCommand(rawCmd);
      if (qlState.quarantined.has(cmd.workerId)) {
        outcomes.set(entry.slot, {
          applied: false,
          reason: 'worker-quarantined',
          workerId: cmd.workerId
        });
        continue;
      }
      const existing = pausedWorkers.get(cmd.workerId);
      if (existing && existing.epoch >= cmd.epoch) {
        outcomes.set(entry.slot, {
          applied: false,
          reason: 'stale-pause-epoch',
          workerId: cmd.workerId,
          pause: existing
        });
        continue;
      }
      const record = {...cmd, slot: entry.slot};
      pausedWorkers.set(cmd.workerId, record);

      const revokedKeys = [];
      if (cmd.paused) {
        for (const [key, lease] of qlState.leases.entries()) {
          if (lease.status === 'active' && lease.owner === cmd.workerId) {
            revokedKeys.push(key);
            quarantineAndLeaseEntries.push({
              slot: `p-${entry.slot}-${key}`,
              isNoOp: false,
              value: {
                op: 'LEASE_REVOKE',
                jobId: lease.jobId,
                shardId: lease.shardId,
                workerId: cmd.workerId,
                leaseEpoch: lease.epoch,
                reason: 'worker-paused'
              }
            });
          }
        }
        if (revokedKeys.length > 0) {
          qlState = applyQuarantinedLeaseLog(quarantineAndLeaseEntries);
        }
      }

      outcomes.set(entry.slot, {
        applied: true,
        reason: cmd.paused ? 'paused' : 'resumed',
        workerId: cmd.workerId,
        revokedKeys,
        pause: record
      });
      continue;
    }

    if (rawCmd?.op === QUARANTINE_OP) {
      validateQuarantineCommand(rawCmd);
      quarantineAndLeaseEntries.push({
        slot: entry.slot,
        isNoOp: false,
        value: rawCmd
      });
      qlState = applyQuarantinedLeaseLog(quarantineAndLeaseEntries);
      outcomes.set(entry.slot, qlState.outcomes.get(entry.slot));
      continue;
    }

    if (!LEASE_OPS.includes(rawCmd?.op)) {
      throw new Error(`Unsupported command op: ${String(rawCmd?.op)}`);
    }
    const cmd = validateLeaseCommand(rawCmd);
    const key = leaseKey(cmd.jobId, cmd.shardId);

    if (cmd.op !== 'LEASE_REVOKE' && pausedWorkers.get(cmd.workerId)?.paused === true) {
      outcomes.set(entry.slot, {
        applied: false,
        reason: 'worker-paused',
        key,
        workerId: cmd.workerId,
        lease: qlState.leases.get(key) ?? null
      });
      continue;
    }

    if (
      cmd.op === 'LEASE_ACQUIRE' &&
      capabilities.get(cmd.workerId)?.foregroundState === 'foreground-busy'
    ) {
      outcomes.set(entry.slot, {
        applied: false,
        reason: 'worker-foreground-busy',
        key,
        workerId: cmd.workerId,
        lease: qlState.leases.get(key) ?? null
      });
      continue;
    }

    quarantineAndLeaseEntries.push({
      slot: entry.slot,
      isNoOp: false,
      value: cmd
    });
    qlState = applyQuarantinedLeaseLog(quarantineAndLeaseEntries);
    outcomes.set(entry.slot, qlState.outcomes.get(entry.slot));
  }

  return {
    leases: qlState.leases,
    quarantined: qlState.quarantined,
    capabilities,
    pausedWorkers,
    outcomes
  };
}

/**
 * Multi-Paxos replicated coordinator with CMP-001 consent/pause/foreground enforcement
 * and CMP-002 measured capability advertisements.
 */
export class AdaptiveLeaseCoordinator {
  constructor({node}) {
    if (!node || typeof node.propose !== 'function' || typeof node.committedLog !== 'function') {
      throw new TypeError('MultiPaxosNode required');
    }
    this.node = node;
  }

  replay() {
    return applyAdaptiveClusterLog(this.node.committedLog({includeNoOp: true}));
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

  getCapability(workerId) {
    assertValidPeerId(workerId, 'workerId');
    const {capabilities} = this.replay();
    return capabilities.get(workerId) ?? null;
  }

  isPaused(workerId) {
    assertValidPeerId(workerId, 'workerId');
    const {pausedWorkers} = this.replay();
    return pausedWorkers.get(workerId)?.paused === true;
  }

  listCapabilities() {
    const {capabilities} = this.replay();
    return [...capabilities.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([, v]) => v);
  }

  snapshot() {
    const {leases, quarantined, capabilities, pausedWorkers} = this.replay();
    const sortEntries = (m) =>
      [...m.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([, v]) => v);
    return {
      leases: sortEntries(leases),
      quarantined: sortEntries(quarantined),
      capabilities: sortEntries(capabilities),
      pausedWorkers: sortEntries(pausedWorkers)
    };
  }

  async advertiseCapability(params) {
    const valid = validateCapabilityCommand({
      op: CAPABILITY_OP,
      ...params,
      advertisedAt: params.advertisedAt ?? Date.now()
    });
    const {slot} = await this.node.propose(valid);
    const {capabilities, outcomes} = this.replay();
    const outcome = outcomes.get(slot) ?? {
      applied: false,
      reason: 'unknown-outcome',
      workerId: valid.workerId
    };
    return {
      slot,
      ...outcome,
      capability: capabilities.get(valid.workerId) ?? outcome.capability ?? null
    };
  }

  async setWorkerPaused({workerId, paused, reason = paused ? 'user-paused' : 'user-resumed', epoch, updatedAt = Date.now()}) {
    const valid = validatePauseCommand({
      op: PAUSE_OP,
      workerId,
      paused,
      reason,
      epoch,
      updatedAt
    });
    const {slot} = await this.node.propose(valid);
    const {pausedWorkers, outcomes} = this.replay();
    const outcome = outcomes.get(slot) ?? {
      applied: false,
      reason: 'unknown-outcome',
      workerId: valid.workerId
    };
    return {
      slot,
      ...outcome,
      pause: pausedWorkers.get(valid.workerId) ?? outcome.pause ?? null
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

  async quarantineWorker(params) {
    const valid = validateQuarantineCommand({
      op: QUARANTINE_OP,
      ...params,
      issuedAt: params.issuedAt ?? Date.now()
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
 * Authorize worker shard execution only when the worker is unpaused, unquarantined,
 * not foreground-busy, and holds the active lease for `(jobId, shardId)` at `leaseEpoch`.
 */
export function assertAuthorizedAdaptiveLease(coordinator, {jobId, shardId, workerId, leaseEpoch}) {
  assertValidPeerId(workerId, 'workerId');
  if (typeof coordinator?.isPaused === 'function' && coordinator.isPaused(workerId)) {
    throw new Error(`worker-paused: ${workerId}`);
  }
  const cap = typeof coordinator?.getCapability === 'function' ? coordinator.getCapability(workerId) : null;
  if (cap && cap.foregroundState === 'foreground-busy') {
    throw new Error(`worker-foreground-busy: ${workerId}`);
  }
  return assertAuthorizedQuarantinedLease(coordinator, {jobId, shardId, workerId, leaseEpoch});
}
