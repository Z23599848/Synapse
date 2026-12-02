import test from 'node:test';
import assert from 'node:assert/strict';
import { placeLayers } from './placement.mjs';

test('proportional contiguous placement', () => {
  assert.deepEqual(placeLayers(8, [3, 1], [8, 8]),
    { status: 'planned', assigned: [6, 2], ranges: [[0, 6], [6, 8]] });
});
test('redistributes around hard caps, excludes zero-capacity peers', () => {
  assert.deepEqual(placeLayers(7, [100, 1, 0], [2, 5, 0]),
    { status: 'planned', assigned: [2, 5, 0], ranges: [[0, 2], [2, 7], [7, 7]] });
});
test('host must have a layer; insufficient capacity fails closed', () => {
  assert.deepEqual(placeLayers(4, [0, 10], [0, 10]), { status: 'insufficient-capacity' });
  assert.deepEqual(placeLayers(4, [1, 1], [1, 2]), { status: 'insufficient-capacity' });
  assert.deepEqual(placeLayers(1, [1, 100], [1, 1]),
    { status: 'planned', assigned: [1, 0], ranges: [[0, 1], [1, 1]] });
});
test('rejects invalid and unbounded inputs', () => {
  for (const args of [
    [0, [1], [1]], [4097, [1], [4096]], [1.5, [1], [1]],
    [1, [], []], [1, [1], [1, 2]], [1, [NaN], [1]],
    [1, [Infinity], [1]], [1, [-1], [1]], [1, [0], [1]],
    [1, [1], [-1]], [1, [1], [4097]], [1, Array(1), [1]],
    [1, [1], Array(1)], [1, Array(65).fill(1), Array(65).fill(1)]
  ]) assert.throws(() => placeLayers(...args), TypeError);
});
test('deterministic exhaustive small capacity vectors', () => {
  let cases = 0;
  for (let n = 1; n <= 4; n++) {
    for (let code = 0; code < 4 ** n; code++) {
      const caps = Array.from({length:n}, (_, i) => Math.floor(code / 4 ** i) % 4);
      const weights = caps.map((c, i) => c ? (i + 1) * 17 : 0);
      for (let L = 1; L <= 8; L++) {
        const result = placeLayers(L, weights, caps);
        assert.deepEqual(result, placeLayers(L, weights, caps));
        if (!caps[0] || caps.reduce((a,b) => a+b,0) < L) {
          assert.deepEqual(result, {status:'insufficient-capacity'});
        } else {
          assert.equal(result.status, 'planned');
          assert.ok(result.assigned[0] >= 1);
          let cursor = 0;
          result.assigned.forEach((a,i) => {
            assert.ok(Number.isInteger(a) && a >= 0 && a <= caps[i]);
            assert.deepEqual(result.ranges[i], [cursor, cursor + a]);
            cursor += a;
          });
          assert.equal(cursor,L);
        }
        cases++;
      }
    }
  }
  assert.equal(cases, 2720);
});
