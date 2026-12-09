import test from 'node:test';
import assert from 'node:assert/strict';
import {preflightSafetensors} from '../p3-r05/preflight.mjs';
import {parseSafetensors, tensorF32} from '../p3-r03/vendor/pooled/engine/safetensors.js';
import {syntheticFile} from '../p3-r08/initialize.mjs';
import {
  PROTOCOL_VERSION,
  MAX_FRAME_BYTES,
  HIDDEN_DIM,
  MAX_SEQ,
  hostInventory,
  workerInventory,
  syntheticShardFile,
  encodeActivationFrame,
  encodeControlFrame,
  decodePeerFrame,
  decodeActivationFrame,
  createMonotonicSequenceGuard
} from './shard-protocol.mjs';

test('host and worker shard inventories are strictly disjoint and worker has no embed/norm', () => {
  const host = hostInventory();
  const worker = workerInventory();
  assert.equal(host.size, 11);
  assert.equal(worker.size, 9);
  for (const name of worker.keys()) {
    assert.equal(host.has(name), false, `overlap on ${name}`);
    assert.ok(name.startsWith('model.layers.1.'));
  }
  assert.equal(host.has('model.embed_tokens.weight'), true);
  assert.equal(host.has('model.norm.weight'), true);
  assert.equal(worker.has('model.embed_tokens.weight'), false);
  assert.equal(worker.has('model.norm.weight'), false);
});

test('syntheticShardFile passes preflightSafetensors and matches R08 tensor values', () => {
  const fullTensors = parseSafetensors(syntheticFile());
  for (const inv of [hostInventory(), workerInventory()]) {
    const shard = syntheticShardFile(inv);
    const report = preflightSafetensors(shard, inv, {maxConvertedBytes: 16384});
    assert.equal(report.status, 'structurally-valid');
    assert.equal(report.executionAllowed, false);
    const parsed = parseSafetensors(shard);
    assert.deepEqual(Object.keys(parsed).sort(), [...inv.keys()].sort());
    for (const name of inv.keys()) {
      assert.deepEqual(Array.from(tensorF32(parsed[name])), Array.from(tensorF32(fullTensors[name])));
    }
  }
});

test('activation and control frames round-trip within MAX_FRAME_BYTES', () => {
  const sessionId = 'p3-r11-sess-01';
  const vec = Float32Array.from([0.1, -0.2, 0.3, -0.4, 0.5, -0.6, 0.7, -0.8]);
  const raw = encodeActivationFrame({sessionId, stage: 'hidden-in', pos: 2, hidden: vec});
  assert.ok(new TextEncoder().encode(raw).byteLength <= MAX_FRAME_BYTES);
  const decoded = decodeActivationFrame(raw, {expectedSessionId: sessionId, expectedStage: 'hidden-in', expectedPos: 2});
  assert.equal(decoded.sessionId, sessionId);
  assert.equal(decoded.stage, 'hidden-in');
  assert.equal(decoded.pos, 2);
  assert.ok(decoded.hidden instanceof Float32Array);
  assert.equal(decoded.hidden.length, HIDDEN_DIM);
  for (let i = 0; i < HIDDEN_DIM; i++) {
    assert.ok(Math.abs(decoded.hidden[i] - vec[i]) < 1e-6);
  }

  const ctrlRaw = encodeControlFrame({sessionId, type: 'revoke', reason: 'worker-consent-revoked'});
  const ctrl = decodePeerFrame(ctrlRaw, {expectedSessionId: sessionId});
  assert.deepEqual(ctrl, {kind: 'control', sessionId, type: 'revoke', reason: 'worker-consent-revoked'});
  assert.throws(
    () => decodeActivationFrame(ctrlRaw, {expectedSessionId: sessionId, expectedStage: 'hidden-out', expectedPos: 0}),
    /peer-control-revoke:worker-consent-revoked/
  );
});

test('decodeActivationFrame rejects oversized, malformed, schema-drifted, and non-finite inputs', () => {
  const sessionId = 'sess-1';
  const validObj = {v: PROTOCOL_VERSION, kind: 'activation', sessionId, stage: 'hidden-out', pos: 0, hidden: [0, 1, 2, 3, 4, 5, 6, 7]};
  assert.throws(() => decodeActivationFrame('not-json', {expectedSessionId: sessionId, expectedStage: 'hidden-out', expectedPos: 0}), /invalid frame JSON/);
  assert.throws(() => decodeActivationFrame(' '.repeat(MAX_FRAME_BYTES + 1), {expectedSessionId: sessionId, expectedStage: 'hidden-out', expectedPos: 0}), /MAX_FRAME_BYTES/);
  assert.throws(() => decodeActivationFrame(JSON.stringify({...validObj, v: 'wrong'}), {expectedSessionId: sessionId, expectedStage: 'hidden-out', expectedPos: 0}), /version/);
  assert.throws(() => decodeActivationFrame(JSON.stringify({...validObj, sessionId: 'other'}), {expectedSessionId: sessionId, expectedStage: 'hidden-out', expectedPos: 0}), /sessionId/);
  assert.throws(() => decodeActivationFrame(JSON.stringify({...validObj, extra: 1}), {expectedSessionId: sessionId, expectedStage: 'hidden-out', expectedPos: 0}), /schema/);
  assert.throws(() => decodeActivationFrame(JSON.stringify({...validObj, stage: 'hidden-in'}), {expectedSessionId: sessionId, expectedStage: 'hidden-out', expectedPos: 0}), /stage/);
  assert.throws(() => decodeActivationFrame(JSON.stringify({...validObj, pos: 1}), {expectedSessionId: sessionId, expectedStage: 'hidden-out', expectedPos: 0}), /position/);
  assert.throws(() => decodeActivationFrame(JSON.stringify({...validObj, hidden: [0, 1, 2]}), {expectedSessionId: sessionId, expectedStage: 'hidden-out', expectedPos: 0}), /hidden vector/);
  assert.throws(() => decodeActivationFrame(JSON.stringify({...validObj, hidden: [0, 1, 2, 3, 4, 5, 6, null]}), {expectedSessionId: sessionId, expectedStage: 'hidden-out', expectedPos: 0}), /non-finite/);
  assert.throws(() => encodeActivationFrame({sessionId, stage: 'hidden-in', pos: 0, hidden: [0, 1, 2, 3, 4, 5, 6, Number.NaN]}), /non-finite/);
  assert.throws(() => encodeActivationFrame({sessionId, stage: 'hidden-in', pos: 0, hidden: [0, 1, 2, 3, 4, 5, 6, Infinity]}), /non-finite/);
});

test('monotonic sequence guard enforces strict 0..MAX_SEQ-1 progression without replay or skip', () => {
  const guard = createMonotonicSequenceGuard({maxSeq: 4});
  assert.equal(guard.advance(0), 0);
  assert.throws(() => guard.advance(0), /sequence violation/);
  assert.throws(() => guard.advance(2), /sequence violation/);
  assert.equal(guard.advance(1), 1);
  assert.equal(guard.advance(2), 2);
  assert.equal(guard.advance(3), 3);
  assert.throws(() => guard.advance(4), /sequence violation/);
  assert.throws(() => createMonotonicSequenceGuard({maxSeq: MAX_SEQ + 1}), /invalid maxSeq/);
});
