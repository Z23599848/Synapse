// P-00: Ballot total ordering, canonical value encoding, and core Paxos invariants.
// Pure ESM, zero dependencies.

const PEER_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_VALUE_DEPTH = 8;

export const NO_OP = Object.freeze({__paxosNoOp: true});

export function isNoOp(value) {
  return Boolean(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value).length === 1 &&
      value.__paxosNoOp === true
  );
}

export function assertValidPeerId(peerId, label = 'peerId') {
  if (typeof peerId !== 'string' || !PEER_ID_RE.test(peerId)) {
    throw new TypeError(`Invalid ${label}`);
  }
  return peerId;
}

export function assertValidBallot(ballot, label = 'ballot') {
  if (!ballot || typeof ballot !== 'object' || Array.isArray(ballot)) {
    throw new TypeError(`Invalid ${label}`);
  }
  const keys = Object.keys(ballot);
  if (
    keys.length !== 2 ||
    !Object.hasOwn(ballot, 'round') ||
    !Object.hasOwn(ballot, 'proposerId')
  ) {
    throw new TypeError(`Invalid ${label} fields`);
  }
  if (!Number.isSafeInteger(ballot.round) || ballot.round < 1) {
    throw new RangeError(`Invalid ${label} round`);
  }
  assertValidPeerId(ballot.proposerId, `${label}.proposerId`);
  return {round: ballot.round, proposerId: ballot.proposerId};
}

export function compareBallot(a, b) {
  if (a == null && b == null) return 0;
  if (a == null) return -1;
  if (b == null) return 1;
  if (a.round !== b.round) return a.round < b.round ? -1 : 1;
  if (a.proposerId === b.proposerId) return 0;
  return a.proposerId < b.proposerId ? -1 : 1;
}

export function nextBallot(highestBallot, proposerId) {
  assertValidPeerId(proposerId, 'proposerId');
  const round = highestBallot ? assertValidBallot(highestBallot, 'highestBallot').round + 1 : 1;
  if (!Number.isSafeInteger(round)) {
    throw new RangeError('Ballot round overflow');
  }
  return Object.freeze({round, proposerId});
}

export function ballotKey(ballot) {
  const b = assertValidBallot(ballot);
  return `${b.round}:${b.proposerId}`;
}

function normalizeValue(value, depth, seen) {
  if (depth > MAX_VALUE_DEPTH) {
    throw new RangeError('Proposal value exceeds maximum nesting depth');
  }
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError('Proposal value contains non-finite number');
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value !== 'object') {
    throw new TypeError(`Unsupported proposal value type: ${typeof value}`);
  }
  if (seen.has(value)) {
    throw new TypeError('Proposal value contains circular reference');
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => normalizeValue(item, depth + 1, seen));
    }
    const keys = Object.keys(value).sort();
    const out = {};
    for (const k of keys) {
      if (FORBIDDEN_KEYS.has(k)) {
        throw new TypeError(`Forbidden proposal value key: ${k}`);
      }
      out[k] = normalizeValue(value[k], depth + 1, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

export function cloneCanonicalValue(value) {
  return normalizeValue(value, 0, new Set());
}

export function canonicalValueJson(value) {
  return JSON.stringify(normalizeValue(value, 0, new Set()));
}

export function valuesEqual(a, b) {
  return canonicalValueJson(a) === canonicalValueJson(b);
}
