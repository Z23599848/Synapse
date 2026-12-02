import test from 'node:test';
import assert from 'node:assert/strict';
import { preflightSafetensors } from './preflight.mjs';

const pins = () => new Map([['model.a',{dtype:'BF16',shape:[2,2]}],['model.b',{dtype:'F32',shape:[2]}]]);
const header = () => ({'model.a':{dtype:'BF16',shape:[2,2],data_offsets:[0,8]},
  'model.b':{dtype:'F32',shape:[2],data_offsets:[8,16]},__metadata__:{format:'pt'}});
function make(h=header(), payload=16) {
  let s = typeof h==='string'?h:JSON.stringify(h);
  s += ' '.repeat((8-s.length%8)%8);
  const b = new TextEncoder().encode(s);
  const out = new ArrayBuffer(8+b.length+payload);
  new DataView(out).setBigUint64(0,BigInt(b.length),true);
  new Uint8Array(out,8,b.length).set(b);
  return out;
}
const run = (b,p=pins(),max=64) => preflightSafetensors(b,p,{maxConvertedBytes:max});

test('valid mixed BF16/F32 exact inventory, conversion accounting, no execution',()=>{
  const r=run(make());
  assert.equal(r.status,'structurally-valid'); assert.equal(r.executionAllowed,false);
  assert.equal(r.payloadBytes,16); assert.equal(r.convertedBytes,24);
  assert.deepEqual(r.tensors.map(x=>x.name),['model.a','model.b']);
});
test('header length is checked before decoding',()=>{
  for(const n of [0n,1n,262145n,2n**63n]){
    const b=make();new DataView(b).setBigUint64(0,n,true);
    assert.throws(()=>run(b),/header length/);
  }
  assert.throws(()=>run(new ArrayBuffer(8)),/buffer size/);
});
test('invalid UTF-8, JSON and duplicate decoded keys are rejected',()=>{
  const b=make();new Uint8Array(b)[9]=255;
  assert.throws(()=>run(b));
  assert.throws(()=>run(make('{"x":null}')),/unsupported/);
  assert.throws(()=>run(make('{"x":{},"\\u0078":{}}')),/duplicate/);
  assert.throws(()=>run(make('{"x":{"shape":[1],"shape":[1]}}')),/duplicate/);
});
test('inventory must exactly match names, dimensions and dtypes',()=>{
  let h=header();delete h['model.b'];assert.throws(()=>run(make(h)),/inventory/);
  h=header();h['model.c']=h['model.b'];delete h['model.b'];assert.throws(()=>run(make(h)),/unexpected/);
  h=header();h['model.a'].shape=[4];assert.throws(()=>run(make(h)),/expected dtype/);
  h=header();h['model.a'].dtype='F32';assert.throws(()=>run(make(h)),/expected dtype/);
  h=header();h['model.a'].dtype='I64';assert.throws(()=>run(make(h)),/descriptor/);
});
test('rank, zero, excessive and overflowing dimensions fail closed',()=>{
  for(const shape of [[],[0],[65537],[65536,65536],[1,1,1,1,1]]){
    const h=header();h['model.a'].shape=shape;
    assert.throws(()=>run(make(h)),/rank|dimension|element/);
  }
});
test('bounds, overlap, gaps and trailing payload fail closed',()=>{
  let h=header();h['model.b'].data_offsets=[8,17];assert.throws(()=>run(make(h)),/offsets/);
  h=header();h['model.b'].data_offsets=[4,12];assert.throws(()=>run(make(h)),/overlap/);
  h=header();h['model.b'].data_offsets=[12,20];assert.throws(()=>run(make(h,20)),/gap/);
  assert.throws(()=>run(make(header(),20)),/trailing/);
  h=header();h['model.b'].data_offsets=[10,18];assert.throws(()=>run(make(h,18)),/unaligned/);
});
test('invalid descriptors, metadata and conversion budget rejected',()=>{
  let h=header();h['model.a'].extra=1;assert.throws(()=>run(make(h)),/descriptor/);
  h=header();h.__metadata__={format:1};assert.throws(()=>run(make(h)),/metadata/);
  assert.throws(()=>run(make(),pins(),23),/conversion budget exceeded/);
  assert.throws(()=>run(make(),pins(),Infinity),/invalid conversion budget/);
});
test('restricted parser rejects unsafe integers and excess nesting',()=>{
  assert.throws(()=>run(make('{"x":9007199254740993}')),/unsafe header integer/);
  assert.throws(()=>run(make('{"x":[[[[[[1]]]]]]}')),/complexity/);
});
test('shared and resizable buffers and invalid expected inventory rejected',()=>{
  assert.throws(()=>run(new SharedArrayBuffer(128)),/buffer size/);
  assert.throws(()=>run(new ArrayBuffer(128,{maxByteLength:256})),/buffer size/);
  assert.throws(()=>run(make(),new Map()),/inventory/);
  const p=pins();p.set('model.a',{dtype:'F32',shape:[0]});
  assert.throws(()=>run(make(),p),/dimension/);
});
