// Bounded fail-closed wire framing for Synapse Paxos consensus (synapse.paxos.v1).
// Pure ESM, zero dependencies.
import {
  assertValidBallot,
  assertValidPeerId,
  canonicalValueJson,
  cloneCanonicalValue
} from './ballot.mjs';

export const PAXOS_PROTOCOL_VERSION = 'synapse.paxos.v1';
export const MAX_FRAME_BYTES = 4096;
export const MAX_VALUE_BYTES = 1024;
export const MAX_SLOTS = 256;
export const MAX_PROMISE_ENTRIES = 32;
export const MESSAGE_TYPES = Object.freeze([
  'PREPARE',
  'PROMISE',
  'ACCEPT',
  'ACCEPTED',
  'NACK',
  'DECIDE',
  'SYNC_REQUEST'
]);

const CLUSTER_RE = /^[A-Za-z0-9._-]{1,64}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const utf8 = new TextEncoder();

function assertClusterId(clusterId) {
  if (typeof clusterId !== 'string' || !CLUSTER_RE.test(clusterId)) {
    throw new TypeError('Invalid clusterId');
  }
  return clusterId;
}

function assertSlot(slot, label = 'slot') {
  if (!Number.isSafeInteger(slot) || slot < 0 || slot >= MAX_SLOTS) {
    throw new RangeError(`Invalid ${label}`);
  }
  return slot;
}

function assertBoundedValue(value) {
  const canonical = canonicalValueJson(value);
  if (utf8.encode(canonical).byteLength > MAX_VALUE_BYTES) {
    throw new RangeError('Proposal value exceeds MAX_VALUE_BYTES');
  }
  return cloneCanonicalValue(value);
}

function assertExactKeys(obj, expectedKeys, label) {
  const actual = Object.keys(obj);
  if (actual.length !== expectedKeys.length) {
    throw new TypeError(`Unexpected ${label} fields`);
  }
  for (const key of expectedKeys) {
    if (!Object.hasOwn(obj, key)) {
      throw new TypeError(`Missing ${label} field: ${key}`);
    }
  }
}

function checkNoForbiddenKeys(obj) {
  for (const k of Object.keys(obj)) {
    if (FORBIDDEN_KEYS.has(k)) {
      throw new TypeError(`Forbidden key: ${k}`);
    }
  }
}

function validateAndNormalizeMessage(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    throw new TypeError('Paxos message must be an object');
  }
  checkNoForbiddenKeys(msg);
  const type = msg.type;
  if (!MESSAGE_TYPES.includes(type)) {
    throw new TypeError('Unsupported Paxos message type');
  }
  const clusterId = assertClusterId(msg.clusterId);
  const from = assertValidPeerId(msg.from, 'from');
  const v = msg.v ?? PAXOS_PROTOCOL_VERSION;
  if (v !== PAXOS_PROTOCOL_VERSION) {
    throw new TypeError('Unsupported Paxos protocol version');
  }

  switch (type) {
    case 'PREPARE': {
      assertExactKeys(
        msg,
        Object.hasOwn(msg, 'v')
          ? ['v', 'type', 'clusterId', 'from', 'slot', 'ballot', 'multi']
          : ['type', 'clusterId', 'from', 'slot', 'ballot', 'multi'],
        'PREPARE'
      );
      if (typeof msg.multi !== 'boolean') {
        throw new TypeError('PREPARE multi must be boolean');
      }
      return {
        v: PAXOS_PROTOCOL_VERSION,
        type,
        clusterId,
        from,
        slot: assertSlot(msg.slot),
        ballot: assertValidBallot(msg.ballot),
        multi: msg.multi
      };
    }
    case 'PROMISE': {
      assertExactKeys(
        msg,
        Object.hasOwn(msg, 'v')
          ? ['v', 'type', 'clusterId', 'from', 'slot', 'ballot', 'acceptedBallot', 'acceptedValue', 'multi', 'entries']
          : ['type', 'clusterId', 'from', 'slot', 'ballot', 'acceptedBallot', 'acceptedValue', 'multi', 'entries'],
        'PROMISE'
      );
      if (typeof msg.multi !== 'boolean') {
        throw new TypeError('PROMISE multi must be boolean');
      }
      const acceptedBallot = msg.acceptedBallot === null ? null : assertValidBallot(msg.acceptedBallot, 'acceptedBallot');
      const acceptedValue = acceptedBallot === null ? null : assertBoundedValue(msg.acceptedValue);
      if (acceptedBallot === null && msg.acceptedValue !== null) {
        throw new TypeError('PROMISE acceptedValue must be null when acceptedBallot is null');
      }
      if (!Array.isArray(msg.entries) || msg.entries.length > MAX_PROMISE_ENTRIES) {
        throw new TypeError('Invalid PROMISE entries');
      }
      if (!msg.multi && msg.entries.length > 0) {
        throw new TypeError('Single-decree PROMISE must not carry entries');
      }
      const entries = msg.entries.map((entry) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          throw new TypeError('Invalid PROMISE entry');
        }
        checkNoForbiddenKeys(entry);
        assertExactKeys(entry, ['slot', 'acceptedBallot', 'acceptedValue'], 'PROMISE entry');
        const entrySlot = assertSlot(entry.slot, 'entry.slot');
        if (entrySlot < msg.slot) {
          throw new RangeError('PROMISE entry slot below requested slot');
        }
        return {
          slot: entrySlot,
          acceptedBallot: assertValidBallot(entry.acceptedBallot, 'entry.acceptedBallot'),
          acceptedValue: assertBoundedValue(entry.acceptedValue)
        };
      });
      return {
        v: PAXOS_PROTOCOL_VERSION,
        type,
        clusterId,
        from,
        slot: assertSlot(msg.slot),
        ballot: assertValidBallot(msg.ballot),
        acceptedBallot,
        acceptedValue,
        multi: msg.multi,
        entries
      };
    }
    case 'ACCEPT':
    case 'ACCEPTED':
    case 'DECIDE': {
      assertExactKeys(
        msg,
        Object.hasOwn(msg, 'v')
          ? ['v', 'type', 'clusterId', 'from', 'slot', 'ballot', 'value']
          : ['type', 'clusterId', 'from', 'slot', 'ballot', 'value'],
        type
      );
      return {
        v: PAXOS_PROTOCOL_VERSION,
        type,
        clusterId,
        from,
        slot: assertSlot(msg.slot),
        ballot: assertValidBallot(msg.ballot),
        value: assertBoundedValue(msg.value)
      };
    }
    case 'NACK': {
      assertExactKeys(
        msg,
        Object.hasOwn(msg, 'v')
          ? ['v', 'type', 'clusterId', 'from', 'slot', 'ballot', 'highestBallot']
          : ['type', 'clusterId', 'from', 'slot', 'ballot', 'highestBallot'],
        'NACK'
      );
      return {
        v: PAXOS_PROTOCOL_VERSION,
        type,
        clusterId,
        from,
        slot: assertSlot(msg.slot),
        ballot: assertValidBallot(msg.ballot),
        highestBallot: assertValidBallot(msg.highestBallot, 'highestBallot')
      };
    }
    case 'SYNC_REQUEST': {
      assertExactKeys(
        msg,
        Object.hasOwn(msg, 'v')
          ? ['v', 'type', 'clusterId', 'from', 'fromSlot']
          : ['type', 'clusterId', 'from', 'fromSlot'],
        'SYNC_REQUEST'
      );
      return {
        v: PAXOS_PROTOCOL_VERSION,
        type,
        clusterId,
        from,
        fromSlot: assertSlot(msg.fromSlot, 'fromSlot')
      };
    }
  }
}

export function encodePaxosFrame(msg) {
  const normalized = validateAndNormalizeMessage(msg);
  const wire = JSON.stringify(normalized);
  if (utf8.encode(wire).byteLength > MAX_FRAME_BYTES) {
    throw new RangeError('Encoded Paxos frame exceeds MAX_FRAME_BYTES');
  }
  return wire;
}

export function decodePaxosFrame(raw, {clusterId, allowedPeers} = {}) {
  assertClusterId(clusterId);
  if (!(allowedPeers instanceof Set) || allowedPeers.size === 0) {
    throw new TypeError('allowedPeers Set required');
  }
  if (typeof raw !== 'string' || raw.length === 0) {
    throw new TypeError('Paxos frame must be a non-empty string');
  }
  if (utf8.encode(raw).byteLength > MAX_FRAME_BYTES) {
    throw new RangeError('Paxos frame exceeds MAX_FRAME_BYTES');
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new SyntaxError('Malformed Paxos frame JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new TypeError('Paxos frame must decode to a JSON object');
  }
  if (!Object.hasOwn(parsed, 'v') || parsed.v !== PAXOS_PROTOCOL_VERSION) {
    throw new TypeError('Invalid Paxos protocol version');
  }
  const normalized = validateAndNormalizeMessage(parsed);
  if (normalized.clusterId !== clusterId) {
    throw new TypeError('Paxos clusterId mismatch');
  }
  if (!allowedPeers.has(normalized.from)) {
    throw new TypeError('Unauthorized Paxos sender');
  }
  return normalized;
}
