// Independent scalar Float64 reference, fixed R08 synthetic fixture only.
// No Pooled compute kernels, GPU, model downloads, or remote inputs.
import {syntheticFile,expectedInventory} from '../p3-r08/initialize.mjs';

const D=8,H=2,HD=4,KV=4,M=16,V=32,L=2,MAX_SEQ=8,EPS=1e-5,THETA=10000;
function fixtureWeights(){
  // Only the deterministic in-process fixture is read, never an external file.
  const bytes=syntheticFile(),dv=new DataView(bytes);
  const headerSize=Number(dv.getBigUint64(0,true));
  const head=JSON.parse(new TextDecoder().decode(new Uint8Array(bytes,8,headerSize)));
  const weights=new Map();
  for(const [name,spec] of expectedInventory()){
    const item=head[name],n=spec.shape.reduce((a,b)=>a*b,1);
    if(item.dtype!=='F32'||item.shape.join(',')!==spec.shape.join(',')||
       item.data_offsets[1]-item.data_offsets[0]!==n*4)throw Error('fixture contract mismatch');
    weights.set(name,Array.from({length:n},(_,i)=>dv.getFloat32(8+headerSize+item.data_offsets[0]+4*i,true)));
  }
  return weights;
}
const sum=xs=>xs.reduce((a,b)=>a+b,0);
function dot(a,b){return sum(a.map((x,i)=>x*b[i]));}
function mv(w,x,rows){
  return Array.from({length:rows},(_,r)=>dot(w.slice(r*x.length,(r+1)*x.length),x));
}
function rms(x,w){
  const scale=1/Math.sqrt(dot(x,x)/x.length+EPS);
  return x.map((v,i)=>v*scale*w[i]);
}
function rope(x,pos){
  const y=x.slice();
  for(let h=0;h<x.length/HD;h++){
    for(let j=0;j<HD/2;j++){
      const a=h*HD+j,b=a+HD/2,angle=pos*THETA**(-2*j/HD);
      const c=Math.cos(angle),s=Math.sin(angle);
      y[a]=x[a]*c-x[b]*s;y[b]=x[b]*c+x[a]*s;
    }
  }
  return y;
}
function softmax(x){
  const m=Math.max(...x),e=x.map(v=>Math.exp(v-m)),total=sum(e);
  return e.map(v=>v/total);
}
function add(a,b){return a.map((x,i)=>x+b[i]);}

export function referenceLogits(tokens){
  if(!Array.isArray(tokens)||tokens.length<1||tokens.length>MAX_SEQ||
    Array.from(tokens).some(t=>!Number.isInteger(t)||t<0||t>=V))
    throw new TypeError('invalid synthetic token sequence');
  const w=fixtureWeights(),embed=w.get('model.embed_tokens.weight');
  const history=Array.from({length:L},()=>({keys:[],values:[]}));
  return tokens.map((token,pos)=>{
    let x=embed.slice(token*D,(token+1)*D);
    for(let l=0;l<L;l++){
      const p='model.layers.'+l+'.',get=n=>w.get(p+n);
      let y=rms(x,get('input_layernorm.weight'));
      const q=rope(mv(get('self_attn.q_proj.weight'),y,D),pos);
      const k=rope(mv(get('self_attn.k_proj.weight'),y,KV),pos);
      const v=mv(get('self_attn.v_proj.weight'),y,KV);
      const {keys,values}=history[l];keys.push(k);values.push(v);
      const attn=[];
      for(let h=0;h<H;h++){
        const qh=q.slice(h*HD,(h+1)*HD);
        // Both query heads share the single KV head in this fixed fixture.
        const prob=softmax(keys.map(key=>dot(qh,key)/Math.sqrt(HD)));
        for(let j=0;j<HD;j++)attn.push(sum(prob.map((p,t)=>p*values[t][j])));
      }
      x=add(x,mv(get('self_attn.o_proj.weight'),attn,D));
      y=rms(x,get('post_attention_layernorm.weight'));
      const gate=mv(get('mlp.gate_proj.weight'),y,M),up=mv(get('mlp.up_proj.weight'),y,M);
      x=add(x,mv(get('mlp.down_proj.weight'),gate.map((g,i)=>g/(1+Math.exp(-g))*up[i]),D));
    }
    return mv(embed,rms(x,w.get('model.norm.weight')),V);
  });
}

// Fixed tolerances for this experiment, not validated production thresholds.
// GPU logits must have the exact shape and finite values; no silent truncation.
export function compareLogits(actual,expected){
  if(!Array.isArray(actual)||!Array.isArray(expected)||actual.length!==expected.length||
    actual.length<1||actual.length>MAX_SEQ)throw new TypeError('invalid logits batch');
  let maxAbsoluteError=0,mismatches=0,compared=0;
  for(let t=0;t<expected.length;t++){
    const a=actual[t],b=expected[t];
    if(!(Array.isArray(a)||a instanceof Float32Array||a instanceof Float64Array)||
      !(Array.isArray(b)||b instanceof Float32Array||b instanceof Float64Array)||
      a.length!==V||b.length!==V)throw new TypeError('invalid logits shape');
    for(let i=0;i<V;i++){
      if(!Number.isFinite(a[i])||!Number.isFinite(b[i]))throw new TypeError('nonfinite logits');
      const err=Math.abs(a[i]-b[i]);maxAbsoluteError=Math.max(maxAbsoluteError,err);
      if(err>1e-4+1e-4*Math.abs(b[i]))mismatches++;
      compared++;
    }
  }
  return {passed:mismatches===0,mismatches,compared,maxAbsoluteError,executionAllowed:false};
}
