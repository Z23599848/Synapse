import {isNoOp} from '../consensus/ballot.mjs';
import {check, exact, validId} from '../discovery/contacts.mjs';
import {decode64, digest, encode64, randomNonce} from './identity.mjs';

export const RECOVERY_POLICY_DOMAIN = 'synapse/p1/guardian-policy/v1';
export const RECOVERY_ATTEST_DOMAIN = 'synapse/p1/guardian-attest/v1';
export const DEVICE_REVOKE_DOMAIN = 'synapse/p1/device-revoke/v1';
export const IDENTITY_OPS = Object.freeze([
  'GUARDIAN_POLICY_SET',
  'RECOVERY_ATTEST',
  'DEVICE_REVOKE',
  'NAME_CLAIM',
  'NAME_RELEASE'
]);
export const MAX_RECORD_BYTES = 1400;

const ALIAS_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const UTC_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const ALG = {name: 'ECDSA', hash: 'SHA-256'};
const CURVE = {name: 'ECDSA', namedCurve: 'P-256'};
const enc = new TextEncoder();

function assertUtcIso(value, label) {
  check(typeof value === 'string' && UTC_ISO_RE.test(value), `Invalid ${label}`);
  const ms = Date.parse(value);
  check(Number.isFinite(ms) && new Date(ms).toISOString() === value, `Non-canonical ${label}`);
  return ms;
}

function assertAlias(name) {
  check(
    typeof name === 'string' && name.length >= 3 && name.length <= 24 && ALIAS_RE.test(name),
    'Invalid canonical name'
  );
}

function assertCleanReason(reason) {
  check(
    typeof reason === 'string' && reason.length >= 1 && reason.length <= 128 && !/[\r\n\0]/.test(reason),
    'Invalid revocation reason'
  );
}

function canonicalPolicyBytes(body) {
  return enc.encode(
    JSON.stringify([
      RECOVERY_POLICY_DOMAIN,
      1,
      body.rootPeerId,
      body.guardians,
      body.threshold,
      body.seq,
      body.updatedAtUtc
    ])
  );
}

function canonicalAttestBytes(body) {
  return enc.encode(
    JSON.stringify([
      RECOVERY_ATTEST_DOMAIN,
      1,
      body.guardianPeerId,
      body.oldRootPeerId,
      body.newRootPeerId,
      body.newRootSpki,
      body.recoveryNonce,
      body.issuedAtUtc
    ])
  );
}

function canonicalRevokeBytes(body) {
  return enc.encode(
    JSON.stringify([
      DEVICE_REVOKE_DOMAIN,
      1,
      body.rootPeerId,
      body.devicePeerId,
      body.reason,
      body.seq,
      body.revokedAtUtc
    ])
  );
}

function validatePolicyStructure(policy) {
  check(exact(policy, ['v', 'body', 'spki', 'signature']) && policy.v === 1, 'Invalid guardian policy envelope');
  const b = policy.body;
  check(
    exact(b, ['rootPeerId', 'guardians', 'threshold', 'seq', 'updatedAtUtc']),
    'Invalid guardian policy body'
  );
  validId(b.rootPeerId);
  check(Array.isArray(b.guardians) && b.guardians.length >= 2 && b.guardians.length <= 7, 'Guardians count must be in [2, 7]');
  let prev = '';
  for (const g of b.guardians) {
    validId(g);
    check(g !== b.rootPeerId, 'Root cannot be its own guardian');
    check(g > prev, 'Guardians must be sorted and unique');
    prev = g;
  }
  check(Number.isSafeInteger(b.threshold) && b.threshold >= 2 && b.threshold <= b.guardians.length, 'Invalid guardian threshold');
  check(Number.isSafeInteger(b.seq) && b.seq >= 1, 'Invalid policy sequence');
  assertUtcIso(b.updatedAtUtc, 'updatedAtUtc');
  decode64(policy.spki, 91);
  decode64(policy.signature, 64);
  check(enc.encode(JSON.stringify(policy)).byteLength <= MAX_RECORD_BYTES, 'Guardian policy exceeds byte limit');
  return b;
}

export async function signGuardianPolicy(
  rootIdentity,
  {guardians, threshold, seq = 1, updatedAtUtc = new Date().toISOString()}
) {
  check(rootIdentity?.privateKey && rootIdentity?.spki && rootIdentity?.peerId, 'Valid rootIdentity required');
  validId(rootIdentity.peerId);
  const sorted = [...new Set(guardians ?? [])].sort();
  check(sorted.length === (guardians?.length ?? 0), 'Duplicate guardian PeerId');
  const body = {
    rootPeerId: rootIdentity.peerId,
    guardians: sorted,
    threshold,
    seq,
    updatedAtUtc
  };
  const signature = encode64(await globalThis.crypto.subtle.sign(ALG, rootIdentity.privateKey, canonicalPolicyBytes(body)));
  const policy = {v: 1, body, spki: rootIdentity.spki, signature};
  validatePolicyStructure(policy);
  return policy;
}

export async function verifyGuardianPolicy(policy) {
  const b = validatePolicyStructure(policy);
  const spkiBytes = decode64(policy.spki, 91);
  check((await digest(spkiBytes)) === b.rootPeerId, 'Policy signer spki fingerprint mismatch');
  const key = await globalThis.crypto.subtle.importKey('spki', spkiBytes, CURVE, true, ['verify']);
  const ok = await globalThis.crypto.subtle.verify(ALG, key, decode64(policy.signature, 64), canonicalPolicyBytes(b));
  check(ok, 'Invalid guardian policy signature');
  return {v: 1, body: {...b, guardians: [...b.guardians]}, spki: policy.spki, signature: policy.signature};
}

function validateAttestStructure(att) {
  check(exact(att, ['v', 'body', 'spki', 'signature']) && att.v === 1, 'Invalid recovery attestation envelope');
  const b = att.body;
  check(
    exact(b, ['guardianPeerId', 'oldRootPeerId', 'newRootPeerId', 'newRootSpki', 'recoveryNonce', 'issuedAtUtc']),
    'Invalid recovery attestation body'
  );
  validId(b.guardianPeerId);
  validId(b.oldRootPeerId);
  validId(b.newRootPeerId);
  check(b.oldRootPeerId !== b.newRootPeerId, 'oldRootPeerId and newRootPeerId must differ');
  check(b.guardianPeerId !== b.oldRootPeerId && b.guardianPeerId !== b.newRootPeerId, 'Guardian must be distinct from old and new roots');
  decode64(b.newRootSpki, 91);
  decode64(b.recoveryNonce, 16);
  assertUtcIso(b.issuedAtUtc, 'issuedAtUtc');
  decode64(att.spki, 91);
  decode64(att.signature, 64);
  check(enc.encode(JSON.stringify(att)).byteLength <= MAX_RECORD_BYTES, 'Recovery attestation exceeds byte limit');
  return b;
}

export async function signRecoveryAttestation(
  guardianIdentity,
  {oldRootPeerId, newRootPeerId, newRootSpki, recoveryNonce = randomNonce(), issuedAtUtc = new Date().toISOString()}
) {
  check(guardianIdentity?.privateKey && guardianIdentity?.spki && guardianIdentity?.peerId, 'Valid guardianIdentity required');
  validId(guardianIdentity.peerId);
  check((await digest(decode64(newRootSpki, 91))) === newRootPeerId, 'newRootSpki fingerprint mismatch');
  const body = {
    guardianPeerId: guardianIdentity.peerId,
    oldRootPeerId,
    newRootPeerId,
    newRootSpki,
    recoveryNonce,
    issuedAtUtc
  };
  const signature = encode64(await globalThis.crypto.subtle.sign(ALG, guardianIdentity.privateKey, canonicalAttestBytes(body)));
  const att = {v: 1, body, spki: guardianIdentity.spki, signature};
  validateAttestStructure(att);
  return att;
}

export async function verifyRecoveryAttestation(att) {
  const b = validateAttestStructure(att);
  check((await digest(decode64(b.newRootSpki, 91))) === b.newRootPeerId, 'newRootSpki fingerprint mismatch');
  const spkiBytes = decode64(att.spki, 91);
  check((await digest(spkiBytes)) === b.guardianPeerId, 'Attestation guardian spki mismatch');
  const key = await globalThis.crypto.subtle.importKey('spki', spkiBytes, CURVE, true, ['verify']);
  const ok = await globalThis.crypto.subtle.verify(ALG, key, decode64(att.signature, 64), canonicalAttestBytes(b));
  check(ok, 'Invalid recovery attestation signature');
  return {v: 1, body: {...b}, spki: att.spki, signature: att.signature};
}

function validateDeviceRevokeStructure(rev) {
  check(exact(rev, ['v', 'body', 'spki', 'signature']) && rev.v === 1, 'Invalid device revocation envelope');
  const b = rev.body;
  check(exact(b, ['rootPeerId', 'devicePeerId', 'reason', 'seq', 'revokedAtUtc']), 'Invalid device revocation body');
  validId(b.rootPeerId);
  validId(b.devicePeerId);
  check(b.rootPeerId !== b.devicePeerId, 'devicePeerId must differ from rootPeerId');
  assertCleanReason(b.reason);
  check(Number.isSafeInteger(b.seq) && b.seq >= 1, 'Invalid revocation seq');
  assertUtcIso(b.revokedAtUtc, 'revokedAtUtc');
  decode64(rev.spki, 91);
  decode64(rev.signature, 64);
  check(enc.encode(JSON.stringify(rev)).byteLength <= MAX_RECORD_BYTES, 'Device revocation exceeds byte limit');
  return b;
}

export async function signDeviceRevocation(
  rootIdentity,
  {devicePeerId, reason = 'device-lost', seq = 1, revokedAtUtc = new Date().toISOString()}
) {
  check(rootIdentity?.privateKey && rootIdentity?.spki && rootIdentity?.peerId, 'Valid rootIdentity required');
  validId(rootIdentity.peerId);
  const body = {
    rootPeerId: rootIdentity.peerId,
    devicePeerId,
    reason,
    seq,
    revokedAtUtc
  };
  const signature = encode64(await globalThis.crypto.subtle.sign(ALG, rootIdentity.privateKey, canonicalRevokeBytes(body)));
  const rev = {v: 1, body, spki: rootIdentity.spki, signature};
  validateDeviceRevokeStructure(rev);
  return rev;
}

export async function verifyDeviceRevocation(rev) {
  const b = validateDeviceRevokeStructure(rev);
  const spkiBytes = decode64(rev.spki, 91);
  check((await digest(spkiBytes)) === b.rootPeerId, 'Device revocation root spki mismatch');
  const key = await globalThis.crypto.subtle.importKey('spki', spkiBytes, CURVE, true, ['verify']);
  const ok = await globalThis.crypto.subtle.verify(ALG, key, decode64(rev.signature, 64), canonicalRevokeBytes(b));
  check(ok, 'Invalid device revocation signature');
  return {v: 1, body: {...b}, spki: rev.spki, signature: rev.signature};
}

/**
 * Deterministic Multi-Paxos reducer for M-of-N guardian social key recovery,
 * device revocation, and first-commit-wins username collision resolution (`ID-002`).
 */
export function applyIdentityRecoveryLog(committedEntries, {networkId}) {
  validId(networkId);
  if (!Array.isArray(committedEntries)) {
    throw new TypeError('committedEntries must be an array');
  }

  const policies = new Map();
  const pendingRecoveries = new Map();
  const revokedRoots = new Map();
  const revokedDevices = new Map();
  const names = new Map();
  const collisions = new Map();
  const outcomes = new Map();

  for (const entry of committedEntries) {
    if (!entry || entry.isNoOp || isNoOp(entry.value)) {
      continue;
    }
    const raw = entry.value;
    if (!raw || typeof raw !== 'object' || !IDENTITY_OPS.includes(raw.op)) {
      throw new Error(`Unsupported identity recovery op: ${String(raw?.op)}`);
    }

    if (raw.op === 'GUARDIAN_POLICY_SET') {
      const b = validatePolicyStructure(raw.policy);
      if (revokedRoots.has(b.rootPeerId)) {
        outcomes.set(entry.slot, {applied: false, reason: 'root-revoked', rootPeerId: b.rootPeerId});
        continue;
      }
      const prev = policies.get(b.rootPeerId);
      if (prev && prev.body.seq >= b.seq) {
        outcomes.set(entry.slot, {applied: false, reason: 'stale-policy-seq', rootPeerId: b.rootPeerId});
        continue;
      }
      policies.set(b.rootPeerId, raw.policy);
      outcomes.set(entry.slot, {
        applied: true,
        reason: 'policy-set',
        rootPeerId: b.rootPeerId,
        threshold: b.threshold
      });
      continue;
    }

    if (raw.op === 'RECOVERY_ATTEST') {
      const b = validateAttestStructure(raw.attestation);
      if (revokedRoots.has(b.oldRootPeerId)) {
        outcomes.set(entry.slot, {applied: false, reason: 'root-already-revoked', oldRootPeerId: b.oldRootPeerId});
        continue;
      }
      const policy = policies.get(b.oldRootPeerId);
      if (!policy) {
        outcomes.set(entry.slot, {applied: false, reason: 'no-guardian-policy', oldRootPeerId: b.oldRootPeerId});
        continue;
      }
      if (!policy.body.guardians.includes(b.guardianPeerId)) {
        outcomes.set(entry.slot, {applied: false, reason: 'unauthorized-guardian', guardianPeerId: b.guardianPeerId});
        continue;
      }

      const rKey = `${b.oldRootPeerId}:${b.newRootPeerId}:${b.recoveryNonce}`;
      const pending = pendingRecoveries.get(rKey) ?? {
        oldRootPeerId: b.oldRootPeerId,
        newRootPeerId: b.newRootPeerId,
        recoveryNonce: b.recoveryNonce,
        attestations: new Map()
      };
      if (pending.attestations.has(b.guardianPeerId)) {
        outcomes.set(entry.slot, {applied: false, reason: 'duplicate-attestation', guardianPeerId: b.guardianPeerId});
        continue;
      }
      pending.attestations.set(b.guardianPeerId, raw.attestation);
      pendingRecoveries.set(rKey, pending);

      if (pending.attestations.size >= policy.body.threshold) {
        revokedRoots.set(b.oldRootPeerId, {
          supersededBy: b.newRootPeerId,
          recoveryNonce: b.recoveryNonce,
          completedAtSlot: entry.slot,
          guardians: [...pending.attestations.keys()].sort()
        });
        const migratedNames = [];
        for (const [name, rec] of names.entries()) {
          if (rec.owner === b.oldRootPeerId) {
            rec.owner = b.newRootPeerId;
            migratedNames.push(name);
          }
        }
        migratedNames.sort();
        outcomes.set(entry.slot, {
          applied: true,
          reason: 'recovery-completed',
          oldRootPeerId: b.oldRootPeerId,
          newRootPeerId: b.newRootPeerId,
          attestationCount: pending.attestations.size,
          migratedNames
        });
      } else {
        outcomes.set(entry.slot, {
          applied: true,
          reason: 'attestation-recorded',
          oldRootPeerId: b.oldRootPeerId,
          newRootPeerId: b.newRootPeerId,
          attestationCount: pending.attestations.size,
          threshold: policy.body.threshold
        });
      }
      continue;
    }

    if (raw.op === 'DEVICE_REVOKE') {
      const b = validateDeviceRevokeStructure(raw.revocation);
      if (revokedRoots.has(b.rootPeerId)) {
        outcomes.set(entry.slot, {applied: false, reason: 'root-revoked', rootPeerId: b.rootPeerId});
        continue;
      }
      const dKey = `${b.rootPeerId}::${b.devicePeerId}`;
      if (revokedDevices.has(dKey)) {
        outcomes.set(entry.slot, {applied: false, reason: 'already-revoked', devicePeerId: b.devicePeerId});
        continue;
      }
      revokedDevices.set(dKey, raw.revocation);
      outcomes.set(entry.slot, {
        applied: true,
        reason: 'device-revoked',
        rootPeerId: b.rootPeerId,
        devicePeerId: b.devicePeerId
      });
      continue;
    }

    if (raw.op === 'NAME_CLAIM') {
      check(exact(raw, ['op', 'networkId', 'name', 'rootPeerId', 'seq', 'claimedAt']), 'Invalid NAME_CLAIM command');
      validId(raw.networkId);
      assertAlias(raw.name);
      validId(raw.rootPeerId);
      check(Number.isSafeInteger(raw.seq) && raw.seq >= 1, 'Invalid NAME_CLAIM seq');
      check(Number.isSafeInteger(raw.claimedAt) && raw.claimedAt >= 0, 'Invalid claimedAt');

      if (raw.networkId !== networkId) {
        outcomes.set(entry.slot, {applied: false, reason: 'wrong-network'});
        continue;
      }
      if (revokedRoots.has(raw.rootPeerId)) {
        outcomes.set(entry.slot, {applied: false, reason: 'root-revoked', rootPeerId: raw.rootPeerId});
        continue;
      }

      const existing = names.get(raw.name);
      if (existing && existing.owner !== raw.rootPeerId) {
        const cSet = collisions.get(raw.name) ?? new Set();
        cSet.add(raw.rootPeerId);
        collisions.set(raw.name, cSet);
        outcomes.set(entry.slot, {
          applied: false,
          reason: 'name-collision',
          name: raw.name,
          currentOwner: existing.owner,
          claimant: raw.rootPeerId,
          disambiguatedHandle: `${raw.name}#${raw.rootPeerId.slice(0, 6)}`
        });
        continue;
      }
      if (existing && existing.owner === raw.rootPeerId) {
        if (raw.seq <= existing.seq) {
          outcomes.set(entry.slot, {applied: false, reason: 'stale-name-seq', name: raw.name});
          continue;
        }
        existing.seq = raw.seq;
        existing.claimedAt = raw.claimedAt;
        outcomes.set(entry.slot, {applied: true, reason: 'name-renewed', name: raw.name, owner: raw.rootPeerId});
        continue;
      }

      names.set(raw.name, {name: raw.name, owner: raw.rootPeerId, seq: raw.seq, claimedAt: raw.claimedAt, slot: entry.slot});
      outcomes.set(entry.slot, {applied: true, reason: 'name-claimed', name: raw.name, owner: raw.rootPeerId});
      continue;
    }

    if (raw.op === 'NAME_RELEASE') {
      check(exact(raw, ['op', 'networkId', 'name', 'rootPeerId', 'releasedAt']), 'Invalid NAME_RELEASE command');
      validId(raw.networkId);
      assertAlias(raw.name);
      validId(raw.rootPeerId);
      check(Number.isSafeInteger(raw.releasedAt) && raw.releasedAt >= 0, 'Invalid releasedAt');

      const existing = names.get(raw.name);
      if (!existing) {
        outcomes.set(entry.slot, {applied: false, reason: 'name-not-found', name: raw.name});
        continue;
      }
      if (existing.owner !== raw.rootPeerId) {
        outcomes.set(entry.slot, {applied: false, reason: 'not-name-owner', name: raw.name, currentOwner: existing.owner});
        continue;
      }
      names.delete(raw.name);
      collisions.delete(raw.name);
      outcomes.set(entry.slot, {applied: true, reason: 'name-released', name: raw.name});
    }
  }

  return {networkId, policies, pendingRecoveries, revokedRoots, revokedDevices, names, collisions, outcomes};
}

/**
 * Multi-Paxos coordinator for decentralized social key recovery, device revocation,
 * and deterministic username collision handling (`ID-002`).
 */
export class PaxosIdentityCoordinator {
  constructor({node, networkId}) {
    if (!node || typeof node.propose !== 'function' || typeof node.committedLog !== 'function') {
      throw new TypeError('MultiPaxosNode required');
    }
    validId(networkId);
    this.node = node;
    this.networkId = networkId;
  }

  replay() {
    return applyIdentityRecoveryLog(this.node.committedLog({includeNoOp: true}), {networkId: this.networkId});
  }

  async setGuardianPolicy(signedPolicy) {
    const verified = await verifyGuardianPolicy(signedPolicy);
    const {slot} = await this.node.propose({op: 'GUARDIAN_POLICY_SET', policy: verified});
    const state = this.replay();
    return {slot, ...(state.outcomes.get(slot) ?? {applied: false, reason: 'unknown-outcome'})};
  }

  async submitRecoveryAttestation(signedAttestation) {
    const verified = await verifyRecoveryAttestation(signedAttestation);
    const {slot} = await this.node.propose({op: 'RECOVERY_ATTEST', attestation: verified});
    const state = this.replay();
    return {slot, ...(state.outcomes.get(slot) ?? {applied: false, reason: 'unknown-outcome'})};
  }

  async revokeDevice(signedRevocation) {
    const verified = await verifyDeviceRevocation(signedRevocation);
    const {slot} = await this.node.propose({op: 'DEVICE_REVOKE', revocation: verified});
    const state = this.replay();
    return {slot, ...(state.outcomes.get(slot) ?? {applied: false, reason: 'unknown-outcome'})};
  }

  async claimName({name, rootPeerId, seq = 1, claimedAt = Date.now()}) {
    assertAlias(name);
    validId(rootPeerId);
    const {slot} = await this.node.propose({
      op: 'NAME_CLAIM',
      networkId: this.networkId,
      name,
      rootPeerId,
      seq,
      claimedAt
    });
    const state = this.replay();
    return {slot, ...(state.outcomes.get(slot) ?? {applied: false, reason: 'unknown-outcome'})};
  }

  async releaseName({name, rootPeerId, releasedAt = Date.now()}) {
    assertAlias(name);
    validId(rootPeerId);
    const {slot} = await this.node.propose({
      op: 'NAME_RELEASE',
      networkId: this.networkId,
      name,
      rootPeerId,
      releasedAt
    });
    const state = this.replay();
    return {slot, ...(state.outcomes.get(slot) ?? {applied: false, reason: 'unknown-outcome'})};
  }

  resolveRoot(peerId) {
    validId(peerId);
    const {revokedRoots} = this.replay();
    const chain = [peerId];
    let curr = peerId;
    for (let i = 0; i < 16; i++) {
      const rev = revokedRoots.get(curr);
      if (!rev) break;
      curr = rev.supersededBy;
      chain.push(curr);
    }
    return {
      queriedPeerId: peerId,
      currentRoot: curr,
      revoked: curr !== peerId,
      chain
    };
  }

  isDeviceRevoked(rootPeerId, devicePeerId) {
    validId(rootPeerId);
    validId(devicePeerId);
    const {revokedDevices} = this.replay();
    return revokedDevices.has(`${rootPeerId}::${devicePeerId}`);
  }

  resolveName(name) {
    assertAlias(name);
    const {names, collisions} = this.replay();
    const rec = names.get(name);
    if (!rec) {
      return {status: 'available', name, owner: null, seq: 0, collisions: []};
    }
    const cols = [...(collisions.get(name) ?? [])]
      .sort()
      .map((claimant) => ({claimant, disambiguatedHandle: `${name}#${claimant.slice(0, 6)}`}));
    return {
      status: cols.length > 0 ? 'claimed-with-collisions' : 'claimed',
      name,
      owner: rec.owner,
      seq: rec.seq,
      collisions: cols
    };
  }

  snapshot() {
    const state = this.replay();
    return {
      networkId: state.networkId,
      policies: [...state.policies.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([, v]) => v),
      revokedRoots: [...state.revokedRoots.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([oldRoot, v]) => ({oldRoot, ...v})),
      revokedDevices: [...state.revokedDevices.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([k, v]) => ({key: k, ...v.body})),
      names: [...state.names.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([, v]) => v),
      collisions: [...state.collisions.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([name, set]) => ({name, claimants: [...set].sort()}))
    };
  }
}
