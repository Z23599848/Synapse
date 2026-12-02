import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {initializeSynthetic,syntheticFile,expectedInventory} from './initialize.mjs';

const globals={GPUBufferUsage:{MAP_READ:1,MAP_WRITE:2,COPY_SRC:4,COPY_DST:8,UNIFORM:64,STORAGE:128},
  GPUShaderStage:{COMPUTE:4}};
const previous=new Map();
before(()=>{for(const [k,v] of Object.entries(globals)){
  previous.set(k,Object.getOwnPropertyDescriptor(globalThis,k));
  Object.defineProperty(globalThis,k,{value:v,configurable:true});
}});
after(()=>{for(const [k,v] of previous){if(v)Object.defineProperty(globalThis,k,v);else delete globalThis[k];}});

function fixture({failCompile=false,revokeDuringCompile=false}={}){
  const c=new AbortController(),events=new EventTarget(),buffers=[],pipelines=[],shaders=[];
  const forbidden=()=>{throw Error('GPU dispatch forbidden in initialization mock');};
  let compiling=0;
  const raw={
    limits:{maxBufferSize:65536,maxStorageBufferBindingSize:65536,maxUniformBufferBindingSize:256},
    lost:new Promise(()=>{}),addEventListener:events.addEventListener.bind(events),
    removeEventListener:events.removeEventListener.bind(events),
    createBuffer(d){
      const data=new ArrayBuffer(d.size);
      const b={size:d.size,usage:d.usage,destroys:0,mapped:!!d.mappedAtCreation,
        getMappedRange(){assert.equal(this.mapped,true);return data;},
        unmap(){this.mapped=false;},destroy(){this.destroys++;this.mapped=false;}};
      buffers.push(b);return b;
    },
    createShaderModule(d){
      assert.equal(typeof d.code,'string');assert.ok(d.code.length>0);
      shaders.push(d);return {async getCompilationInfo(){return {messages:[]};}};
    },
    createBindGroupLayout(d){return d;},createPipelineLayout(d){return d;},
    createBindGroup(d){
      for(const entry of d.entries)assert.ok(buffers.includes(entry.resource.buffer));
      return d;
    },
    async createComputePipelineAsync(d){
      compiling++;
      if(compiling===1&&failCompile)throw Error('synthetic compiler failure');
      if(compiling===1&&revokeDuringCompile)c.abort();
      pipelines.push(d.compute.entryPoint);return {getBindGroupLayout(i){return d.layout.bindGroupLayouts[i];}};
    },
    createCommandEncoder:forbidden,pushErrorScope(){},async popErrorScope(){return null;},
    queue:{submit:forbidden,writeBuffer:forbidden,async onSubmittedWorkDone(){}}
  };
  const options={consent:true,signal:c.signal,maxBytes:65536,maxOperations:2048,maxSubmissions:1,maxWriteBytes:64};
  return {raw,c,buffers,pipelines,shaders,options,run(extra={}){return initializeSynthetic(raw,{...options,...extra});}};
}
test('fixed synthetic file deterministic, contains 20 expected tensors',()=>{
  assert.equal(expectedInventory().size,20);
  assert.deepEqual(new Uint8Array(syntheticFile()),new Uint8Array(syntheticFile()));
});
test('actual vendored DenseEngine initializes through the controlled device and releases every buffer',async()=>{
  const f=fixture(),r=await f.run();
  assert.equal(r.layers,2);assert.equal(r.position,0);assert.equal(r.context,8);
  assert.equal(r.tensorCount,20);assert.equal(r.weightBytes,5792);
  assert.ok(r.pipelineCount>20);assert.equal(r.pipelineCount,f.pipelines.length);
  assert.ok(f.shaders.length>20);assert.ok(f.buffers.length>20);
  assert.equal(r.statsBeforeClose.activeCount,f.buffers.length);
  assert.equal(r.statsBeforeClose.spentBytes,f.buffers.reduce((n,b)=>n+b.size,0));
  assert.equal(r.statsBeforeClose.submissions,0);assert.equal(r.statsBeforeClose.writeBytes,0);
  assert.equal(r.statsAfterClose.activeCount,0);assert.ok(f.buffers.every(b=>b.destroys===1));
  assert.equal(r.executionAllowed,false);
});
test('missing consent denies initialization before any device call',async()=>{
  const f=fixture();await assert.rejects(f.run({consent:false}),/consent/);
  assert.equal(f.buffers.length,0);assert.equal(f.pipelines.length,0);
});
test('budget exhaustion during actual initialization releases all allocated buffers',async()=>{
  const f=fixture();await assert.rejects(f.run({maxBytes:128}),/budget/);
  assert.ok(f.buffers.length>0);assert.ok(f.buffers.every(b=>b.destroys===1));
});
test('synthetic pipeline compile error prevents engine initialization',async()=>{
  const f=fixture({failCompile:true});await assert.rejects(f.run(),/shader compile failed/);
  assert.equal(f.buffers.length,0);
});
test('revocation during async compilation prevents engine initialization',async()=>{
  const f=fixture({revokeDuringCompile:true});await assert.rejects(f.run(),/closed|shader compile failed/);
  assert.equal(f.buffers.length,0);
});
