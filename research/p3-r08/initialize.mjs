// P3-R08: synthetic initialization only. No forward calls, no real model or GPU.
import {DenseEngine} from '../p3-r03/vendor/pooled/engine/dense.js';
import {parseSafetensors} from '../p3-r03/vendor/pooled/engine/safetensors.js';
import {preflightSafetensors} from '../p3-r05/preflight.mjs';
import {createControlledDevice} from '../p3-r07/controlled-device.mjs';

export const CFG=Object.freeze({hidden_size:8,num_attention_heads:2,num_key_value_heads:1,
  intermediate_size:16,vocab_size:32,num_hidden_layers:2,rms_norm_eps:1e-5,rope_theta:10000});
export function expectedInventory(){
  const result=new Map();
  const add=(name,shape)=>result.set(name,{dtype:'F32',shape});
  add('model.embed_tokens.weight',[32,8]);add('model.norm.weight',[8]);
  for(let i=0;i<2;i++){
    const p='model.layers.'+i+'.';
    add(p+'input_layernorm.weight',[8]);add(p+'post_attention_layernorm.weight',[8]);
    add(p+'self_attn.q_proj.weight',[8,8]);add(p+'self_attn.k_proj.weight',[4,8]);
    add(p+'self_attn.v_proj.weight',[4,8]);add(p+'self_attn.o_proj.weight',[8,8]);
    add(p+'mlp.gate_proj.weight',[16,8]);add(p+'mlp.up_proj.weight',[16,8]);add(p+'mlp.down_proj.weight',[8,16]);
  }
  return result;
}
// Only fixed, deterministic synthetic tensors. The fixture is not a model artifact pin.
export function syntheticFile(){
  const h={},values=[];
  let offset=0;
  for(const [name,{dtype,shape}] of expectedInventory()){
    const n=shape.reduce((a,b)=>a*b,1),size=n*4;
    h[name]={dtype,shape,data_offsets:[offset,offset+size]};
    for(let i=0;i<n;i++) values.push(name.includes('norm.weight')?1:(i%7-3)/64);
    offset+=size;
  }
  let json=JSON.stringify(h);json+=' '.repeat((8-json.length%8)%8);
  const header=new TextEncoder().encode(json),file=new ArrayBuffer(8+header.length+offset);
  const view=new DataView(file);view.setBigUint64(0,BigInt(header.length),true);
  new Uint8Array(file,8,header.length).set(header);
  values.forEach((v,i)=>view.setFloat32(8+header.length+i*4,v,true));
  return file;
}

// raw must be the controlled synthetic mock supplied by the test harness.
// Trusted lab code only; no runtime device acquisition or execution authorization.
export async function initializeSynthetic(raw,options){
  const file=syntheticFile();
  const preflight=preflightSafetensors(file,expectedInventory(),{maxConvertedBytes:16384});
  const tensors=parseSafetensors(file);
  const session=createControlledDevice(raw,options);
  let result;
  try {
    const engine=await DenseEngine.create({device:session.device,cfg:CFG,tensors,
      layerRange:[0,2],hasEmbed:true,hasHead:true,maxSeq:8,matvecVariant:'naive',
      attnFast:false,fuse:false,mergeQKV:false,headRows:0});
    if(session.stats().closed)throw Error('session closed during initialization');
    if(engine.pos!==0||engine.layers.length!==2||engine.maxSeq!==8||engine.dims.vocab!==32)
      throw Error('unexpected engine initialization state');
    result={layers:engine.layers.length,position:engine.pos,context:engine.maxSeq,
      tensorCount:preflight.tensors.length,weightBytes:preflight.convertedBytes,
      pipelineCount:Object.keys(engine.pipes).length,statsBeforeClose:session.stats()};
  } finally {session.close();}
  return {...result,statsAfterClose:session.stats(),executionAllowed:false};
}
