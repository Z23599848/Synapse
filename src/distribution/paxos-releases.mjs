import {isNoOp} from '../consensus/ballot.mjs';
import {check, exact, validId} from '../discovery/contacts.mjs';
import {verifyRelease} from './release.mjs';

export const RELEASE_GOV_OPS = Object.freeze([
  'RELEASE_PUBLISH',
  'RELEASE_INCIDENT_FREEZE',
  'RELEASE_ROLLBACK',
  'RELEASE_INCIDENT_RESOLVE'
]);
export const SEVERITIES = Object.freeze(['high', 'critical']);

const INCIDENT_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

function assertCounter(value, label) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${label} must be a positive safe integer`);
  }
}

function assertBoundedText(value, label, maxLen = 160) {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLen || /[\r\n\0]/.test(value)) {
    throw new TypeError(`${label} must be a non-empty string (<= ${maxLen} chars, no control chars)`);
  }
}

function assertNonNegInt(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative safe integer`);
  }
}

export function validateReleasePublish(cmd) {
  check(
    exact(cmd, [
      'op',
      'networkId',
      'signer',
      'protocol',
      'minCompatibleProtocol',
      'sequence',
      'manifestId',
      'publishedAt',
      'notes'
    ]) && cmd.op === 'RELEASE_PUBLISH',
    'Invalid RELEASE_PUBLISH command'
  );
  validId(cmd.networkId);
  validId(cmd.signer);
  assertCounter(cmd.protocol, 'protocol');
  assertCounter(cmd.minCompatibleProtocol, 'minCompatibleProtocol');
  check(cmd.minCompatibleProtocol <= cmd.protocol, 'minCompatibleProtocol cannot exceed protocol');
  assertCounter(cmd.sequence, 'sequence');
  validId(cmd.manifestId);
  assertNonNegInt(cmd.publishedAt, 'publishedAt');
  assertBoundedText(cmd.notes, 'notes', 160);
  return {...cmd};
}

export function validateIncidentFreeze(cmd) {
  check(
    exact(cmd, ['op', 'incidentId', 'severity', 'revokedSequence', 'reason', 'frozenAt']) &&
      cmd.op === 'RELEASE_INCIDENT_FREEZE',
    'Invalid RELEASE_INCIDENT_FREEZE command'
  );
  check(typeof cmd.incidentId === 'string' && INCIDENT_ID_RE.test(cmd.incidentId), 'Invalid incidentId');
  check(SEVERITIES.includes(cmd.severity), 'Invalid incident severity');
  assertCounter(cmd.revokedSequence, 'revokedSequence');
  assertBoundedText(cmd.reason, 'reason', 160);
  assertNonNegInt(cmd.frozenAt, 'frozenAt');
  return {...cmd};
}

export function validateReleaseRollback(cmd) {
  check(
    exact(cmd, ['op', 'incidentId', 'targetSequence', 'targetManifestId', 'reason', 'rolledBackAt']) &&
      cmd.op === 'RELEASE_ROLLBACK',
    'Invalid RELEASE_ROLLBACK command'
  );
  check(typeof cmd.incidentId === 'string' && INCIDENT_ID_RE.test(cmd.incidentId), 'Invalid incidentId');
  assertCounter(cmd.targetSequence, 'targetSequence');
  validId(cmd.targetManifestId);
  assertBoundedText(cmd.reason, 'reason', 160);
  assertNonNegInt(cmd.rolledBackAt, 'rolledBackAt');
  return {...cmd};
}

export function validateIncidentResolve(cmd) {
  check(
    exact(cmd, ['op', 'incidentId', 'resolution', 'resolvedAt']) && cmd.op === 'RELEASE_INCIDENT_RESOLVE',
    'Invalid RELEASE_INCIDENT_RESOLVE command'
  );
  check(typeof cmd.incidentId === 'string' && INCIDENT_ID_RE.test(cmd.incidentId), 'Invalid incidentId');
  assertBoundedText(cmd.resolution, 'resolution', 160);
  assertNonNegInt(cmd.resolvedAt, 'resolvedAt');
  return {...cmd};
}

/**
 * Deterministic Multi-Paxos state-machine reducer for decentralized release pinning,
 * incident freeze, fail-closed rollback, and patch recovery (`OPS-001`, `GOV-001`).
 */
export function applyReleaseGovernanceLog(committedEntries, {networkId, signer}) {
  validId(networkId);
  validId(signer);
  if (!Array.isArray(committedEntries)) {
    throw new TypeError('committedEntries must be an array');
  }

  const releases = new Map();
  const revokedSequences = new Set();
  const incidents = new Map();
  const outcomes = new Map();
  let highestSequence = 0;
  let activeSequence = null;
  let rollbackActive = false;
  let frozen = false;
  let activeIncidentId = null;

  for (const entry of committedEntries) {
    if (!entry || entry.isNoOp || isNoOp(entry.value)) {
      continue;
    }
    const raw = entry.value;
    if (!raw || typeof raw !== 'object' || !RELEASE_GOV_OPS.includes(raw.op)) {
      throw new Error(`Unsupported release governance op: ${String(raw?.op)}`);
    }

    if (raw.op === 'RELEASE_PUBLISH') {
      const cmd = validateReleasePublish(raw);
      if (cmd.networkId !== networkId || cmd.signer !== signer) {
        outcomes.set(entry.slot, {applied: false, reason: 'untrusted-lineage'});
        continue;
      }
      if (frozen) {
        outcomes.set(entry.slot, {
          applied: false,
          reason: 'release-frozen-incident',
          incidentId: activeIncidentId
        });
        continue;
      }
      if (cmd.sequence <= highestSequence) {
        outcomes.set(entry.slot, {
          applied: false,
          reason: 'stale-or-downgrade-sequence',
          sequence: cmd.sequence,
          highestSequence
        });
        continue;
      }

      const rec = {...cmd, slot: entry.slot};
      releases.set(cmd.sequence, rec);
      highestSequence = cmd.sequence;
      activeSequence = cmd.sequence;
      rollbackActive = false;
      outcomes.set(entry.slot, {
        applied: true,
        reason: 'published',
        sequence: cmd.sequence,
        manifestId: cmd.manifestId
      });
      continue;
    }

    if (raw.op === 'RELEASE_INCIDENT_FREEZE') {
      const cmd = validateIncidentFreeze(raw);
      if (!releases.has(cmd.revokedSequence)) {
        outcomes.set(entry.slot, {
          applied: false,
          reason: 'unknown-release-sequence',
          revokedSequence: cmd.revokedSequence
        });
        continue;
      }
      if (incidents.has(cmd.incidentId)) {
        outcomes.set(entry.slot, {
          applied: false,
          reason: 'duplicate-incident-id',
          incidentId: cmd.incidentId
        });
        continue;
      }

      revokedSequences.add(cmd.revokedSequence);
      frozen = true;
      activeIncidentId = cmd.incidentId;

      if (activeSequence === cmd.revokedSequence) {
        const candidates = [...releases.keys()]
          .filter((seq) => !revokedSequences.has(seq))
          .sort((a, b) => b - a);
        activeSequence = candidates.length > 0 ? candidates[0] : null;
        if (activeSequence !== null) {
          rollbackActive = true;
        }
      }

      const incRec = {
        incidentId: cmd.incidentId,
        severity: cmd.severity,
        revokedSequence: cmd.revokedSequence,
        reason: cmd.reason,
        frozenAt: cmd.frozenAt,
        status: 'frozen',
        rollbackTarget: null,
        resolution: null,
        resolvedAt: null
      };
      incidents.set(cmd.incidentId, incRec);
      outcomes.set(entry.slot, {
        applied: true,
        reason: 'incident-frozen',
        incidentId: cmd.incidentId,
        revokedSequence: cmd.revokedSequence,
        activeSequence
      });
      continue;
    }

    if (raw.op === 'RELEASE_ROLLBACK') {
      const cmd = validateReleaseRollback(raw);
      const inc = incidents.get(cmd.incidentId);
      if (!inc) {
        outcomes.set(entry.slot, {applied: false, reason: 'unknown-incident', incidentId: cmd.incidentId});
        continue;
      }
      const target = releases.get(cmd.targetSequence);
      if (!target || revokedSequences.has(cmd.targetSequence) || target.manifestId !== cmd.targetManifestId) {
        outcomes.set(entry.slot, {
          applied: false,
          reason: 'invalid-rollback-target',
          targetSequence: cmd.targetSequence
        });
        continue;
      }
      activeSequence = cmd.targetSequence;
      rollbackActive = true;
      inc.status = 'rolled-back';
      inc.rollbackTarget = cmd.targetSequence;
      outcomes.set(entry.slot, {
        applied: true,
        reason: 'rolled-back',
        incidentId: cmd.incidentId,
        activeSequence
      });
      continue;
    }

    if (raw.op === 'RELEASE_INCIDENT_RESOLVE') {
      const cmd = validateIncidentResolve(raw);
      const inc = incidents.get(cmd.incidentId);
      if (!inc) {
        outcomes.set(entry.slot, {applied: false, reason: 'unknown-incident', incidentId: cmd.incidentId});
        continue;
      }
      if (inc.status === 'resolved') {
        outcomes.set(entry.slot, {applied: false, reason: 'already-resolved', incidentId: cmd.incidentId});
        continue;
      }
      inc.status = 'resolved';
      inc.resolution = cmd.resolution;
      inc.resolvedAt = cmd.resolvedAt;
      if (activeIncidentId === cmd.incidentId) {
        frozen = false;
        activeIncidentId = null;
      }
      outcomes.set(entry.slot, {
        applied: true,
        reason: 'incident-resolved',
        incidentId: cmd.incidentId
      });
    }
  }

  return {
    networkId,
    signer,
    releases,
    revokedSequences: [...revokedSequences].sort((a, b) => a - b),
    highestSequence,
    activeSequence,
    rollbackActive,
    frozen,
    activeIncidentId,
    incidents,
    outcomes
  };
}

/**
 * Multi-Paxos replicated release coordinator binding independent on-quorum trust pins
 * to `src/distribution/release.mjs` (`verifyRelease`).
 */
export class PaxosReleaseGovernor {
  constructor({node, networkId, signer}) {
    if (!node || typeof node.propose !== 'function' || typeof node.committedLog !== 'function') {
      throw new TypeError('MultiPaxosNode required');
    }
    validId(networkId);
    validId(signer);
    this.node = node;
    this.networkId = networkId;
    this.signer = signer;
  }

  replay() {
    return applyReleaseGovernanceLog(this.node.committedLog({includeNoOp: true}), {
      networkId: this.networkId,
      signer: this.signer
    });
  }

  getActiveRelease() {
    const state = this.replay();
    if (state.activeSequence === null) return null;
    if (state.revokedSequences.includes(state.activeSequence)) return null;
    return state.releases.get(state.activeSequence) ?? null;
  }

  checkProtocolCompatibility(peerProtocol) {
    assertCounter(peerProtocol, 'peerProtocol');
    const active = this.getActiveRelease();
    if (!active) {
      return {compatible: false, reason: 'no-active-release', activeProtocol: null, minCompatibleProtocol: null};
    }
    const compatible =
      peerProtocol >= active.minCompatibleProtocol && peerProtocol <= active.protocol;
    return {
      compatible,
      reason: compatible ? 'compatible' : 'incompatible-protocol-version',
      activeProtocol: active.protocol,
      minCompatibleProtocol: active.minCompatibleProtocol
    };
  }

  async verifyActiveBundle(wire) {
    const active = this.getActiveRelease();
    if (!active) {
      throw new Error('no-active-release');
    }
    return verifyRelease(wire, {
      networkId: this.networkId,
      signer: this.signer,
      protocol: active.protocol,
      minSequence: active.sequence,
      manifestId: active.manifestId
    });
  }

  snapshot() {
    const state = this.replay();
    return {
      networkId: state.networkId,
      signer: state.signer,
      highestSequence: state.highestSequence,
      activeSequence: state.activeSequence,
      rollbackActive: state.rollbackActive,
      frozen: state.frozen,
      activeIncidentId: state.activeIncidentId,
      revokedSequences: state.revokedSequences,
      releases: [...state.releases.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, v]) => v),
      incidents: [...state.incidents.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([, v]) => v)
    };
  }

  async #propose(validatedCmd) {
    const {slot} = await this.node.propose(validatedCmd);
    const state = this.replay();
    return {
      slot,
      ...(state.outcomes.get(slot) ?? {applied: false, reason: 'unknown-outcome'}),
      activeRelease: this.getActiveRelease()
    };
  }

  async publishRelease({
    protocol,
    minCompatibleProtocol = protocol,
    sequence,
    manifestId,
    publishedAt = Date.now(),
    notes = 'release'
  }) {
    const cmd = validateReleasePublish({
      op: 'RELEASE_PUBLISH',
      networkId: this.networkId,
      signer: this.signer,
      protocol,
      minCompatibleProtocol,
      sequence,
      manifestId,
      publishedAt,
      notes
    });
    return this.#propose(cmd);
  }

  async freezeIncident({incidentId, severity = 'critical', revokedSequence, reason, frozenAt = Date.now()}) {
    const cmd = validateIncidentFreeze({
      op: 'RELEASE_INCIDENT_FREEZE',
      incidentId,
      severity,
      revokedSequence,
      reason,
      frozenAt
    });
    return this.#propose(cmd);
  }

  async rollbackRelease({
    incidentId,
    targetSequence,
    targetManifestId,
    reason = 'rollback-to-last-known-good',
    rolledBackAt = Date.now()
  }) {
    const cmd = validateReleaseRollback({
      op: 'RELEASE_ROLLBACK',
      incidentId,
      targetSequence,
      targetManifestId,
      reason,
      rolledBackAt
    });
    return this.#propose(cmd);
  }

  async resolveIncident({incidentId, resolution = 'mitigated-and-patched', resolvedAt = Date.now()}) {
    const cmd = validateIncidentResolve({
      op: 'RELEASE_INCIDENT_RESOLVE',
      incidentId,
      resolution,
      resolvedAt
    });
    return this.#propose(cmd);
  }
}
