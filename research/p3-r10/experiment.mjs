// Fixed local synthetic experiment only. No model downloads, peer code or network jobs.
import {DenseEngine} from '../p3-r03/vendor/pooled/engine/dense.js';
import {parseSafetensors} from '../p3-r03/vendor/pooled/engine/safetensors.js';
import {preflightSafetensors} from '../p3-r05/preflight.mjs';
import {createControlledDevice} from '../p3-r07/controlled-device.mjs';
import {CFG,syntheticFile,expectedInventory} from '../p3-r08/initialize.mjs';
import {referenceLogits,compareLogits} from '../p3-r09/cpu-reference.mjs';

const tokens=Object.freeze([1,4,2]);
export async function runSyntheticWebGPU({consent,signal}={}){
  if(consent!==true||!(signal instanceof AbortSignal))throw new Error('explicit local experiment consent required');
  signal.throwIfAborted();
  if(!globalThis.isSecureContext||!navigator.gpu)throw new Error('WebGPU unavailable');
  const adapter=await navigator.gpu.requestAdapter({forceFallbackAdapter:true});
  signal.throwIfAborted();
  if(!adapter)throw new Error('fallback WebGPU adapter unavailable');
  const info=adapter.info;
  if(info?.isFallbackAdapter!==true)throw new Error('fallback adapter not confirmed');
  const raw=await adapter.requestDevice();
  let session,scope=false;
  try{
    signal.throwIfAborted();
    const file=syntheticFile();
    preflightSafetensors(file,expectedInventory(),{maxConvertedBytes:16384});
    const tensors=parseSafetensors(file);
    raw.pushErrorScope('validation');scope=true;
    session=createControlledDevice(raw,{consent,signal,maxBytes:65536,maxOperations:4096,maxSubmissions:6,maxWriteBytes:1024});
    const engine=await DenseEngine.create({device:session.device,cfg:CFG,tensors,
      layerRange:[0,2],hasEmbed:true,hasHead:true,maxSeq:8,matvecVariant:'naive',
      attnFast:false,fuse:false,mergeQKV:false,headRows:0});
    engine.encodeAhead=false;
    const actual=[];
    for(const token of tokens){
      signal.throwIfAborted();
      if(session.stats().closed)throw new Error('session closed');
      const values=await engine.forwardToken(token);
      signal.throwIfAborted();
      if(session.stats().closed)throw new Error('session closed');
      actual.push(Array.from(values));
    }
    await session.device.queue.onSubmittedWorkDone();
    const validation=await raw.popErrorScope();scope=false;
    if(validation)throw new Error('GPU validation: '+validation.message);
    signal.throwIfAborted();
    if(session.stats().closed)throw new Error('session closed');
    if(engine.pos!==tokens.length)throw new Error('unexpected engine position');
    const comparison=compareLogits(actual,referenceLogits([...tokens]));
    const result={mode:'software-fallback-webgpu',physicalGpuVerified:false,
      adapter:{vendor:info.vendor,architecture:info.architecture,device:info.device,description:info.description,isFallbackAdapter:info.isFallbackAdapter},
      tokens:[...tokens],actual,comparison,statsBeforeClose:session.stats()};
    if(!comparison.passed)throw Object.assign(new Error('logits mismatch'),{evidence:result});
    session.close();
    return {...result,statsAfterClose:session.stats()};
  }finally{
    session?.close();
    if(scope)try{await raw.popErrorScope();}catch{}
    raw.destroy();
  }
}
