import test from 'node:test';
import assert from 'node:assert/strict';
import {createControlledDevice} from './controlled-device.mjs';
function fixture(overrides={}){
  const c=new AbortController(),events=new EventTarget(),buffers=[],calls=[];
  let lose;const lost=new Promise(r=>{lose=r;});
  const raw={
    limits:{maxBufferSize:1024,maxStorageBufferBindingSize:512,maxUniformBufferBindingSize:64},
    lost,addEventListener:events.addEventListener.bind(events),removeEventListener:events.removeEventListener.bind(events),
    createBuffer(d){const b={...d,destroys:0,destroy(){this.destroys++;}};buffers.push(b);return b;},
    queue:{submit(a){calls.push(['submit',a]);},writeBuffer(...a){calls.push(['write',...a]);},async onSubmittedWorkDone(){}},
    createCommandEncoder(){return {};},createBindGroupLayout(){return {};},createPipelineLayout(){return {};},
    createBindGroup(){return {};},createShaderModule(){return {};},pushErrorScope(){},
    async createComputePipelineAsync(){return {};},async popErrorScope(){return null;},...overrides
  };
  const options={consent:true,signal:c.signal,maxBytes:512,maxOperations:20,maxSubmissions:2,maxWriteBytes:32};
  return {c,events,buffers,calls,lose,raw,options,make(extra={}){return createControlledDevice(raw,{...options,...extra});}};
}
test('allowlisted facade allocates via ledger and excludes raw device methods',()=>{
  const f=fixture(),s=f.make();
  assert.equal(s.device.destroy,undefined);assert.equal(s.device.raw,undefined);
  const b=s.device.createBuffer({size:32,usage:128});
  assert.equal(b,f.buffers[0]);assert.equal(s.stats().spentBytes,32);
  s.device.__unpackOk=true;assert.equal(s.device.__unpackOk,true);
  s.close();assert.equal(b.destroys,1);assert.equal(s.stats().executionAllowed,false);
});
test('buffer limit denial closes session and destroys previous allocations',()=>{
  const f=fixture(),s=f.make();const b=s.device.createBuffer({size:32,usage:128});
  assert.throws(()=>s.device.createBuffer({size:516,usage:128}),/limit/);
  assert.equal(b.destroys,1);assert.equal(s.stats().closed,true);
});
test('queue writes account typed-array element units and byte units',()=>{
  const f=fixture(),s=f.make(),b=s.device.createBuffer({size:64,usage:8});
  s.device.queue.writeBuffer(b,0,new Float32Array(8),1,3);
  s.device.queue.writeBuffer(b,12,new ArrayBuffer(8));
  assert.equal(s.stats().writeBytes,20);assert.equal(f.calls.length,2);s.close();
});
test('write budget rejects before queue call',()=>{
  const f=fixture(),s=f.make(),b=s.device.createBuffer({size:64,usage:8});
  assert.throws(()=>s.device.queue.writeBuffer(b,0,new Float32Array(9)),/write budget/);
  assert.equal(f.calls.length,0);assert.equal(b.destroys,1);
});
test('foreign buffer or invalid write range rejected',()=>{
  let f=fixture(),s=f.make();
  assert.throws(()=>s.device.queue.writeBuffer({size:64},0,new Uint8Array(4)),/invalid buffer write/);
  f=fixture();s=f.make();const b=s.device.createBuffer({size:16,usage:8});
  assert.throws(()=>s.device.queue.writeBuffer(b,12,new Uint8Array(8)),/range/);
  assert.equal(f.calls.length,0);
});
test('submission and operation budgets fail closed',()=>{
  let f=fixture(),s=f.make();s.device.queue.submit([{}]);s.device.queue.submit([{}]);
  assert.throws(()=>s.device.queue.submit([{}]),/submission budget/);assert.equal(f.calls.length,2);
  f=fixture();s=f.make({maxOperations:1});s.device.createCommandEncoder();
  assert.throws(()=>s.device.createCommandEncoder(),/operation budget/);
});
test('abort revokes queue and releases buffers',()=>{
  const f=fixture(),s=f.make();const b=s.device.createBuffer({size:16,usage:8});f.c.abort();
  assert.equal(s.stats().reason,'revoked');assert.equal(b.destroys,1);
  assert.throws(()=>s.device.queue.submit([{}]),/closed/);
});
test('device loss and uncaptured errors close tracked session',async()=>{
  let f=fixture(),s=f.make();let b=s.device.createBuffer({size:16,usage:8});
  f.lose({reason:'unknown'});await Promise.resolve();
  assert.equal(s.stats().reason,'device-lost');assert.equal(b.destroys,1);
  f=fixture();s=f.make();b=s.device.createBuffer({size:16,usage:8});
  f.events.dispatchEvent(new Event('uncapturederror'));assert.equal(s.stats().reason,'uncaptured-device-error');
  assert.equal(b.destroys,1);
});
test('pending async operation cannot return after revocation',async()=>{
  let finish;const f=fixture({createComputePipelineAsync:()=>new Promise(r=>{finish=r;})});
  const s=f.make(),pending=s.device.createComputePipelineAsync({});f.c.abort();finish({});
  await assert.rejects(pending,/closed/);assert.equal(s.stats().reason,'revoked');
});
test('rejected asynchronous operation closes session',async()=>{
  const f=fixture({async createComputePipelineAsync(){throw Error('compile failed');}});
  const s=f.make(),b=s.device.createBuffer({size:16,usage:8});
  await assert.rejects(s.device.createComputePipelineAsync({}),/compile failed/);
  assert.equal(b.destroys,1);
});
test('expected scoped validation result returned to upstream feature probe',async()=>{
  const error={message:'probe unsupported'};const f=fixture({async popErrorScope(){return error;}});
  const s=f.make();s.device.pushErrorScope('validation');
  assert.equal(await s.device.popErrorScope(),error);assert.equal(s.stats().closed,false);s.close();
});
test('missing consent or invalid capability fails before GPU calls',()=>{
  const f=fixture();assert.throws(()=>f.make({consent:false}),/consent/);
  assert.throws(()=>f.make({maxSubmissions:Infinity}),/limits/);
  f.raw.createShaderModule=null;assert.throws(()=>f.make(),/interface/);assert.equal(f.buffers.length,0);
});
