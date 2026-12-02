import test from 'node:test';
import assert from 'node:assert/strict';
import {denseLogicalMinimum,createBufferLedger} from './gpu-budget.mjs';
const cfg={hidden_size:8,num_attention_heads:2,num_key_value_heads:1,
  intermediate_size:16,vocab_size:32,num_hidden_layers:4};
const opts={maxSeq:16,hasEmbed:true,hasHead:true};
function mock(overrides={}) {
  const made=[];
  const device={limits:{maxBufferSize:1024,maxStorageBufferBindingSize:512,maxUniformBufferBindingSize:64},
    createBuffer(desc){const b={...desc,destroys:0,destroy(){this.destroys++;}};made.push(b);return b;},...overrides};
  const c=new AbortController();
  const options={consent:true,signal:c.signal,maxBytes:1024};
  return {device,made,c,options};
}
test('dense logical minimum accounts for tied weights, KV and scratch',()=>{
  const r=denseLogicalMinimum(cfg,[0,4],opts);
  assert.equal(r.weightBytes,1024+4*4*592+32);
  assert.equal(r.kvBytes,2048);
  assert.equal(r.scratchBytes,736);
  assert.equal(r.largestBufferBytes,1024);
  assert.equal(r.totalBytes,r.weightBytes+r.kvBytes+r.scratchBytes);
  assert.equal(r.executionAllowed,false);
});
test('partition and context reduce expected logical bytes',()=>{
  const a=denseLogicalMinimum(cfg,[0,4],opts);
  const b=denseLogicalMinimum(cfg,[1,3],{maxSeq:8,hasEmbed:false,hasHead:false});
  assert.ok(b.weightBytes<a.weightBytes);assert.equal(b.kvBytes,a.kvBytes/4);
});
test('invalid model shapes, head groups and context rejected',()=>{
  for(const c of [{...cfg,hidden_size:7},{...cfg,num_key_value_heads:3},
    {...cfg,head_dim:3},{...cfg,vocab_size:Infinity}])
    assert.throws(()=>denseLogicalMinimum(c,[0,4],opts),/configuration/);
  assert.throws(()=>denseLogicalMinimum(cfg,[2,2],opts),/range/);
  assert.throws(()=>denseLogicalMinimum(cfg,[0,4],{...opts,maxSeq:4097}),/shape/);
});
test('consent and device limits required; no calls before validation',()=>{
  const f=mock();
  assert.throws(()=>createBufferLedger(f.device,{...f.options,consent:false}),/consent/);
  assert.throws(()=>createBufferLedger({},f.options),/device limits/);
  f.c.abort(); assert.throws(()=>createBufferLedger(f.device,f.options),{name:'AbortError'});
  assert.equal(f.made.length,0);
});
test('per-buffer binding and descriptor limits reject before allocation',()=>{
  const f=mock(),l=createBufferLedger(f.device,f.options);
  for(const d of [{size:513,usage:128},{size:516,usage:128},{size:68,usage:64},
    {size:1028,usage:8},{size:4,usage:3},{size:4,usage:1024},{size:0,usage:8}])
    assert.throws(()=>l.allocate(d));
  assert.equal(f.made.length,0); assert.equal(l.stats().spentBytes,0); l.close();
});
test('release idempotent, budget cumulative even after release',()=>{
  const f=mock(),l=createBufferLedger(f.device,{...f.options,maxBytes:512});
  const a=l.allocate({size:256,usage:128});assert.equal(l.stats().liveLogicalBytes,256);
  assert.equal(a.release(),true);assert.equal(a.release(),false);assert.equal(a.buffer.destroys,1);
  const b=l.allocate({size:256,usage:128});
  assert.throws(()=>l.allocate({size:4,usage:8}),/cumulative/);
  assert.equal(l.stats().spentBytes,512);l.close();assert.equal(b.buffer.destroys,1);
});
test('revocation releases tracked resources and stops future allocations',()=>{
  const f=mock(),l=createBufferLedger(f.device,f.options);
  l.allocate({size:128,usage:128});l.allocate({size:16,usage:64});f.c.abort();
  assert.ok(f.made.every(b=>b.destroys===1)); assert.equal(l.stats().closed,true);
  assert.equal(l.stats().liveLogicalBytes,0);assert.throws(()=>l.allocate({size:4,usage:8}),/closed/);
});
test('allocation failure closes ledger and releases previous buffers',()=>{
  const f=mock(),orig=f.device.createBuffer;let n=0;
  f.device.createBuffer=d=>{if(n++)throw Error('device failure');return orig(d);};
  const l=createBufferLedger(f.device,f.options);l.allocate({size:128,usage:128});
  assert.throws(()=>l.allocate({size:4,usage:8}),/device failure/);
  assert.equal(f.made[0].destroys,1);assert.equal(l.stats().spentBytes,132);
  assert.equal(l.stats().closed,true);
});
test('destroy failure fails closed and records uncertainty',()=>{
  const f=mock(),l=createBufferLedger(f.device,f.options);
  const a=l.allocate({size:4,usage:8});const b=l.allocate({size:4,usage:8});
  a.buffer.destroy=()=>{throw Error('destroy failure');};a.release();
  assert.equal(l.stats().destroyFailures,1);assert.equal(l.stats().closed,true);
  assert.equal(b.buffer.destroys,1);
});

test('multiple destroy failures during close do not recurse or prevent cleanup',()=>{
  const f=mock(),l=createBufferLedger(f.device,f.options);
  for(let i=0;i<20;i++) {
    const a=l.allocate({size:4,usage:8});
    if(i<19) a.buffer.destroy=()=>{throw Error('destroy failure');};
  }
  l.close(); assert.equal(l.stats().destroyFailures,19);
  assert.equal(l.stats().activeCount,0);assert.equal(f.made[19].destroys,1);
});
