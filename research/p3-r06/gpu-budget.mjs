// P3-R06 isolated GPU research: logical lower bound + cumulative buffer ledger.
// No device acquisition, engine integration, dispatch, networking or model execution.
const MiB = 1024 * 1024;
const MAX_SESSION = 1024 * MiB;
const MAX_ALLOCS = 8192;
const STORAGE = 128, UNIFORM = 64, ALLOWED = 1|2|4|8|UNIFORM|STORAGE;
const integer = (n,min,max) => Number.isSafeInteger(n) && n >= min && n <= max;
const check = (ok,message) => { if (!ok) throw new RangeError(message); };

// Tied-embedding Llama-style dense FP32, no Q/K norm, biases, or untied head.
// This is a lower bound, NOT an admission or peak memory estimate.
export function denseLogicalMinimum(cfg, range, {maxSeq,hasEmbed,hasHead} = {}) {
  check(cfg && typeof cfg==='object','invalid model configuration');
  const {hidden_size:d, num_attention_heads:h, num_key_value_heads:k,
    intermediate_size:m, vocab_size:v, num_hidden_layers:l} = cfg;
  check(integer(d,1,16384)&&integer(h,1,256)&&integer(k,1,h)&&
    integer(m,1,65536)&&integer(v,1,262144)&&integer(l,1,512)&&
    d%h===0&&h%k===0&&(cfg.head_dim===undefined||cfg.head_dim===d/h),
    'unsupported dense configuration');
  check(Array.isArray(range)&&range.length===2&&integer(range[0],0,l-1)&&
    integer(range[1],range[0]+1,l),'invalid layer range');
  check(integer(maxSeq,1,4096)&&typeof hasEmbed==='boolean'&&
    typeof hasHead==='boolean','invalid execution shape');
  const n=range[1]-range[0], kv=k*(d/h);
  const perLayer=2*d+2*d*d+2*kv*d+3*m*d;
  const weightBytes=4*(n*perLayer+((hasEmbed||hasHead)?v*d:0)+(hasHead?d:0));
  const kvBytes=4*2*n*maxSeq*kv;
  // Working buffers in DenseEngine initialization: x, xn, tmpDim, stageX,
  // q, k, v, attnOut, gate, up, at least one scores column and two logits buffers.
  const scratchBytes=4*(6*d+2*kv+2*m+h*maxSeq+(hasHead?2*v:0));
  const largestBufferBytes=4*Math.max(d*d,kv*d,m*d,maxSeq*kv,
    (hasEmbed||hasHead)?v*d:0,hasHead?v:0,h*maxSeq);
  const totalBytes=weightBytes+kvBytes+scratchBytes;
  check(Number.isSafeInteger(totalBytes),'unsafe byte arithmetic');
  return {weightBytes,kvBytes,scratchBytes,totalBytes,largestBufferBytes,
    executionAllowed:false,estimateKind:'logical-lower-bound'};
}

// Trusted local device and consent assertion only; no untrusted JS caller boundary.
// Cumulative budget never recovers on release (driver reclamation is asynchronous).
export function createBufferLedger(device,{consent,signal,maxBytes} = {}) {
  check(consent===true&&signal instanceof AbortSignal&&integer(maxBytes,4,MAX_SESSION),
    'explicit consent, signal and session budget required');
  signal.throwIfAborted();
  const limits=device?.limits;
  check(typeof device?.createBuffer==='function'&&limits&&
    integer(limits.maxBufferSize,4,Number.MAX_SAFE_INTEGER)&&
    integer(limits.maxStorageBufferBindingSize,4,Number.MAX_SAFE_INTEGER)&&
    integer(limits.maxUniformBufferBindingSize,4,Number.MAX_SAFE_INTEGER),'invalid device limits');
  const cap={buffer:limits.maxBufferSize,storage:limits.maxStorageBufferBindingSize,
    uniform:limits.maxUniformBufferBindingSize};
  let spent=0, live=0, count=0, closed=false, destroyFailures=0;
  const active=new Set();
  function release(entry) {
    if(!active.delete(entry)) return false;
    live-=entry.size;
    try { entry.buffer.destroy(); }
    catch { destroyFailures++; close(); }
    return true;
  }
  function close() {
    if(closed) return;
    closed=true;
    signal.removeEventListener('abort',close);
    for(const entry of [...active]) release(entry);
  }
  signal.addEventListener('abort',close,{once:true});
  function allocate(desc) {
    if(closed||signal.aborted) throw new Error('allocation ledger closed');
    const size=desc?.size, usage=desc?.usage, mapped=desc?.mappedAtCreation??false;
    check(integer(size,4,MAX_SESSION)&&size%4===0&&
      integer(usage,1,ALLOWED)&&(usage&~ALLOWED)===0&&typeof mapped==='boolean',
      'invalid buffer descriptor');
    // MAP_READ and MAP_WRITE may only be combined with COPY_DST or COPY_SRC, respectively.
    check((!(usage&1)||(usage&~9)===0)&&(!(usage&2)||(usage&~6)===0),
      'invalid map usage');
    check(size<=cap.buffer&&(!(usage&STORAGE)||size<=cap.storage)&&
      (!(usage&UNIFORM)||size<=cap.uniform),'device buffer limit exceeded');
    check(spent+size<=maxBytes&&count<MAX_ALLOCS,'cumulative allocation budget exceeded');
    spent+=size; count++;
    let buffer;
    try { buffer=device.createBuffer({size,usage,mappedAtCreation:mapped});
      if(!buffer||typeof buffer.destroy!=='function') throw new Error('invalid device buffer');
    } catch(error) { close(); throw error; }
    // A synchronous device mock can revoke during allocation.
    if(closed||signal.aborted) {
      try{buffer.destroy();}catch{destroyFailures++;}
      close(); throw new Error('allocation ledger closed');
    }
    const entry={buffer,size}; active.add(entry); live+=size;
    return {buffer,release:()=>release(entry)};
  }
  return {allocate,close,stats:()=>({spentBytes:spent,liveLogicalBytes:live,
    allocationCount:count,activeCount:active.size,closed,destroyFailures})};
}
