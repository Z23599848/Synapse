import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {referenceLogits,compareLogits} from './cpu-reference.mjs';
const golden=JSON.parse(readFileSync(new URL('./golden.json',import.meta.url),'utf8'));
test('CPU reference matches independent NumPy oracle for all 96 logits',()=>{
  const actual=referenceLogits(golden.tokens);
  for(let t=0;t<3;t++)for(let i=0;i<32;i++)
    assert.ok(Math.abs(actual[t][i]-golden.logits[t][i])<1e-10,'logit mismatch '+t+':'+i);
});
test('prefix is causal and results deterministic across calls',()=>{
  const a=referenceLogits([1,4,2]);assert.deepEqual(a,referenceLogits([1,4,2]));
  assert.deepEqual(a.slice(0,2),referenceLogits([1,4]));
  assert.notDeepEqual(a[2],referenceLogits([2])[0]);
});
test('reject invalid or excessive token sequences',()=>{
  for(const x of [[],[32],[-1],[1.5],[NaN],Array(1),Array(9).fill(0),new Uint8Array([1])])
    assert.throws(()=>referenceLogits(x),/invalid synthetic token/);
  assert.equal(referenceLogits(Array(8).fill(1)).length,8);
});
test('float32-rounded logits satisfy explicit numerical tolerance',()=>{
  const b=referenceLogits([1,4,2]),a=b.map(x=>Float32Array.from(x));
  const r=compareLogits(a,b);assert.equal(r.passed,true);assert.equal(r.compared,96);
  assert.equal(r.mismatches,0);assert.equal(r.executionAllowed,false);
});
test('comparator detects corruption and rejects invalid shapes and nonfinite values',()=>{
  const b=referenceLogits([1]),a=b.map(x=>x.slice());a[0][4]+=0.01;
  const r=compareLogits(a,b);assert.equal(r.passed,false);assert.equal(r.mismatches,1);
  assert.throws(()=>compareLogits([],b),/batch/);
  assert.throws(()=>compareLogits([[1]],b),/shape/);
  a[0][4]=NaN;assert.throws(()=>compareLogits(a,b),/nonfinite/);
});
