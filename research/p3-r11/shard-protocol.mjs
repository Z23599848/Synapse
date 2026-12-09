// P3-R11: bounded shard inventory, synthetic shard builder, and fail-closed activation framing.
// Pure ESM, zero dependencies. Treated peer data is untrusted; no model downloads or remote jobs.
import {expectedInventory} from '../p3-r08/initialize.mjs';

export const PROTOCOL_VERSION = 'synapse.p3.shard.v1';
export const MAX_FRAME_BYTES = 512;
export const HIDDEN_DIM = 8;
export const MAX_SEQ = 8;
export const MAX_CONTROL_REASON_CHARS = 96;

const own = (o, k) => Object.hasOwn(o, k);
const utf8Encode = new TextEncoder();
const SESSION_RE = /^[A-Za-z0-9._-]{1,64}$/;
const REASON_RE = /^[A-Za-z0-9._:-]{1,96}$/;

function filterInventory(predicate) {
  const full = expectedInventory();
  const out = new Map();
  for (const [name, spec] of full) {
    if (predicate(name)) out.set(name, {dtype: spec.dtype, shape: [...spec.shape]});
  }
  return out;
}

export function hostInventory() {
  return filterInventory(
    (name) => name === 'model.embed_tokens.weight' || name === 'model.norm.weight' || name.startsWith('model.layers.0.')
  );
}

export function workerInventory() {
  return filterInventory((name) => name.startsWith('model.layers.1.'));
}

// Deterministic synthetic Safetensors shard matching P3-R08 tensor values for the given inventory only.
export function syntheticShardFile(inventory) {
  if (!(inventory instanceof Map) || inventory.size === 0) {
    throw new TypeError('non-empty shard inventory Map required');
  }
  const h = {};
  const values = [];
  let offset = 0;
  for (const [name, spec] of inventory) {
    if (!spec || spec.dtype !== 'F32' || !Array.isArray(spec.shape)) {
      throw new TypeError('invalid shard tensor spec: ' + name);
    }
    const n = spec.shape.reduce((a, b) => a * b, 1);
    const size = n * 4;
    h[name] = {dtype: spec.dtype, shape: [...spec.shape], data_offsets: [offset, offset + size]};
    for (let i = 0; i < n; i++) {
      values.push(name.includes('norm.weight') ? 1 : (i % 7 - 3) / 64);
    }
    offset += size;
  }
  let json = JSON.stringify(h);
  json += ' '.repeat((8 - (json.length % 8)) % 8);
  const header = utf8Encode.encode(json);
  const file = new ArrayBuffer(8 + header.length + offset);
  const view = new DataView(file);
  view.setBigUint64(0, BigInt(header.length), true);
  new Uint8Array(file, 8, header.length).set(header);
  for (let i = 0; i < values.length; i++) {
    view.setFloat32(8 + header.length + i * 4, values[i], true);
  }
  return file;
}

function assertBoundedFrameBytes(text) {
  if (typeof text !== 'string' || text.length === 0) {
    throw new TypeError('frame must be a non-empty string');
  }
  const byteLen = utf8Encode.encode(text).byteLength;
  if (byteLen > MAX_FRAME_BYTES) {
    throw new RangeError('frame exceeds MAX_FRAME_BYTES');
  }
  return byteLen;
}

function assertSessionId(sessionId) {
  if (typeof sessionId !== 'string' || !SESSION_RE.test(sessionId)) {
    throw new TypeError('invalid sessionId');
  }
}

function assertFiniteHidden(hidden) {
  const isArr = Array.isArray(hidden) || hidden instanceof Float32Array || hidden instanceof Float64Array;
  if (!isArr || hidden.length !== HIDDEN_DIM) {
    throw new TypeError('invalid hidden state length');
  }
  const out = new Array(HIDDEN_DIM);
  for (let i = 0; i < HIDDEN_DIM; i++) {
    const v = hidden[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new TypeError('non-finite hidden activation');
    }
    out[i] = Math.fround(v);
  }
  return out;
}

export function encodeActivationFrame({sessionId, stage, pos, hidden} = {}) {
  assertSessionId(sessionId);
  if (stage !== 'hidden-in' && stage !== 'hidden-out') {
    throw new TypeError('invalid activation stage');
  }
  if (!Number.isSafeInteger(pos) || pos < 0 || pos >= MAX_SEQ) {
    throw new RangeError('invalid sequence position');
  }
  const vals = assertFiniteHidden(hidden);
  const encoded = JSON.stringify({v: PROTOCOL_VERSION, kind: 'activation', sessionId, stage, pos, hidden: vals});
  assertBoundedFrameBytes(encoded);
  return encoded;
}

export function encodeControlFrame({sessionId, type, reason} = {}) {
  assertSessionId(sessionId);
  if (type !== 'abort' && type !== 'revoke') {
    throw new TypeError('invalid control frame type');
  }
  if (typeof reason !== 'string' || !REASON_RE.test(reason)) {
    throw new TypeError('invalid control frame reason');
  }
  const encoded = JSON.stringify({v: PROTOCOL_VERSION, kind: 'control', sessionId, type, reason});
  assertBoundedFrameBytes(encoded);
  return encoded;
}

function parseExactObject(raw) {
  assertBoundedFrameBytes(raw);
  let obj;
  try {
    obj = JSON.parse(raw);
  } catch {
    throw new SyntaxError('invalid frame JSON');
  }
  if (!obj || Array.isArray(obj) || typeof obj !== 'object') {
    throw new TypeError('frame must be JSON object');
  }
  if (own(obj, '__proto__') || own(obj, 'constructor') || own(obj, 'prototype')) {
    throw new TypeError('forbidden frame key');
  }
  return obj;
}

export function decodePeerFrame(raw, {expectedSessionId} = {}) {
  assertSessionId(expectedSessionId);
  const obj = parseExactObject(raw);
  if (obj.v !== PROTOCOL_VERSION) {
    throw new TypeError('unsupported protocol version');
  }
  if (obj.sessionId !== expectedSessionId) {
    throw new TypeError('sessionId mismatch');
  }
  if (obj.kind === 'control') {
    const keys = Object.keys(obj);
    if (keys.length !== 5 || !own(obj, 'v') || !own(obj, 'kind') || !own(obj, 'sessionId') || !own(obj, 'type') || !own(obj, 'reason')) {
      throw new TypeError('unexpected control frame schema');
    }
    if (obj.type !== 'abort' && obj.type !== 'revoke') {
      throw new TypeError('invalid control frame type');
    }
    if (typeof obj.reason !== 'string' || !REASON_RE.test(obj.reason)) {
      throw new TypeError('invalid control frame reason');
    }
    return {kind: 'control', sessionId: obj.sessionId, type: obj.type, reason: obj.reason};
  }
  if (obj.kind === 'activation') {
    const keys = Object.keys(obj);
    if (
      keys.length !== 6 ||
      !own(obj, 'v') ||
      !own(obj, 'kind') ||
      !own(obj, 'sessionId') ||
      !own(obj, 'stage') ||
      !own(obj, 'pos') ||
      !own(obj, 'hidden')
    ) {
      throw new TypeError('unexpected activation frame schema');
    }
    if (obj.stage !== 'hidden-in' && obj.stage !== 'hidden-out') {
      throw new TypeError('invalid activation stage');
    }
    if (!Number.isSafeInteger(obj.pos) || obj.pos < 0 || obj.pos >= MAX_SEQ) {
      throw new RangeError('invalid activation pos');
    }
    if (!Array.isArray(obj.hidden) || obj.hidden.length !== HIDDEN_DIM) {
      throw new TypeError('invalid activation hidden vector');
    }
    const hidden = new Float32Array(HIDDEN_DIM);
    for (let i = 0; i < HIDDEN_DIM; i++) {
      const v = obj.hidden[i];
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        throw new TypeError('non-finite activation element');
      }
      hidden[i] = v;
    }
    return {kind: 'activation', sessionId: obj.sessionId, stage: obj.stage, pos: obj.pos, hidden};
  }
  throw new TypeError('unknown frame kind');
}

export function decodeActivationFrame(raw, {expectedSessionId, expectedStage, expectedPos} = {}) {
  const frame = decodePeerFrame(raw, {expectedSessionId});
  if (frame.kind !== 'activation') {
    throw new Error('peer-control-' + frame.type + ':' + frame.reason);
  }
  if (frame.stage !== expectedStage) {
    throw new TypeError('unexpected activation stage');
  }
  if (frame.pos !== expectedPos) {
    throw new RangeError('unexpected activation position');
  }
  return frame;
}

export function createMonotonicSequenceGuard({maxSeq = MAX_SEQ} = {}) {
  if (!Number.isSafeInteger(maxSeq) || maxSeq < 1 || maxSeq > MAX_SEQ) {
    throw new RangeError('invalid maxSeq');
  }
  let nextPos = 0;
  return {
    advance(pos) {
      if (!Number.isSafeInteger(pos) || pos < 0 || pos >= maxSeq || pos !== nextPos) {
        throw new RangeError(`sequence violation: expected ${nextPos}, got ${pos}`);
      }
      nextPos++;
      return pos;
    },
    current() {
      return nextPos;
    }
  };
}
