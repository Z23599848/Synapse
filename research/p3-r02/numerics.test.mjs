import test from 'node:test';
import assert from 'node:assert/strict';
import { greedyToken, q4RoundTrip } from './numerics.mjs';

test('greedy selection is deterministic, first index wins ties', () => {
  assert.equal(greedyToken(Float32Array.of(-5, -1, -1, -3)), 1);
  assert.equal(greedyToken(Float32Array.of(4)), 0);
  assert.equal(greedyToken(Float32Array.of(-0, 0)), 0);
});
test('zero and exactly representable Q4 block', () => {
  const zero = q4RoundTrip(new Float32Array(32));
  assert.deepEqual(zero.decoded, new Float32Array(32));
  assert.ok(zero.packed.every(x => x === 0x88));
  const data = Float32Array.from({length:32}, (_,i) => (i % 16) - 8);
  const q = q4RoundTrip(data);
  assert.deepEqual(q.decoded, data);
  assert.equal(q.packed.length, 16);
  assert.equal(q.scales.length, 1);
});
test('multi-block deterministic quantisation with bounded synthetic error', () => {
  const data = Float32Array.from({length:96}, (_,i) => 3 * Math.sin(i));
  const first = q4RoundTrip(data);
  assert.deepEqual(first, q4RoundTrip(data));
  assert.equal(first.packed.length, 48);
  assert.equal(first.scales.length, 2);
  for (let i = 0; i < data.length; i++)
    assert.ok(Math.abs(data[i] - first.decoded[i]) <= 0.4);
});
test('reject malformed, oversize, nonfinite and shared tensors', () => {
  for (const v of [[], new Float64Array(32), new Float32Array(0),
    new Float32Array(65568), Float32Array.of(NaN), Float32Array.of(Infinity),
    new Float32Array(new SharedArrayBuffer(128))])
    assert.throws(() => greedyToken(v), TypeError);
  assert.throws(() => q4RoundTrip(new Float32Array(31)), TypeError);
  const bad = new Float32Array(32); bad[0] = NaN;
  assert.throws(() => q4RoundTrip(bad), TypeError);
});
test('reject unrepresentable scales, not silent zero or infinity', () => {
  const small = new Float32Array(32); small[0] = 1e-12;
  const large = new Float32Array(32); large[0] = 1e10;
  assert.throws(() => q4RoundTrip(small), RangeError);
  assert.throws(() => q4RoundTrip(large), RangeError);
});
