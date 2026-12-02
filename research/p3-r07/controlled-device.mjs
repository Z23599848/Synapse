// Restricted local WebGPU interface for pinned DenseEngine research.
// Does not acquire a GPU, authorize model execution, or sandbox arbitrary code.
import {createBufferLedger} from '../p3-r06/gpu-budget.mjs';

const syncMethods=['createCommandEncoder','createBindGroupLayout','createPipelineLayout',
  'createBindGroup','createShaderModule','pushErrorScope'];
const asyncMethods=['createComputePipelineAsync','popErrorScope'];
const safe=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
const require=(ok,msg)=>{if(!ok)throw new TypeError(msg);};

export function createControlledDevice(raw,{consent,signal,maxBytes,maxOperations,maxSubmissions,maxWriteBytes}={}){
  require(consent===true&&signal instanceof AbortSignal,'explicit consent and signal required');
  signal.throwIfAborted();
  require(safe(maxOperations,1,100000)&&safe(maxSubmissions,1,4096)&&
    safe(maxWriteBytes,1,1024*1024*1024),'invalid execution limits');
  require(raw&&typeof raw.addEventListener==='function'&&typeof raw.removeEventListener==='function'&&
    raw.lost&&typeof raw.lost.then==='function'&&
    [...syncMethods,...asyncMethods,'createBuffer'].every(k=>typeof raw[k]==='function')&&
    ['submit','writeBuffer','onSubmittedWorkDone'].every(k=>typeof raw.queue?.[k]==='function'),
    'incomplete device interface');
  const ledger=createBufferLedger(raw,{consent,signal,maxBytes});
  const owned=new WeakSet();
  let operations=0,submissions=0,writeBytes=0,reason=null;
  function close(why='closed'){
    if(reason!==null)return;
    reason=why;
    signal.removeEventListener('abort',abort);
    raw.removeEventListener('uncapturederror',uncaptured);
    ledger.close();
  }
  function abort(){close('revoked');}
  function uncaptured(){close('uncaptured-device-error');}
  function guard(){
    if(reason!==null||signal.aborted||ledger.stats().closed){
      close(signal.aborted?'revoked':'ledger-closed');
      throw new Error('controlled device closed');
    }
  }
  function charge(){
    guard();
    if(operations>=maxOperations){close('operation-budget');throw new RangeError('operation budget exceeded');}
    operations++;
  }
  function sync(fn){
    charge();
    try{const r=fn();guard();return r;}
    catch(error){close('device-call-failed');throw error;}
  }
  async function asyncCall(fn){
    charge();
    try{const r=await fn();guard();return r;}
    catch(error){close('device-call-failed');throw error;}
  }
  signal.addEventListener('abort',abort,{once:true});
  raw.addEventListener('uncapturederror',uncaptured);
  Promise.resolve(raw.lost).then(()=>close('device-lost'),()=>close('device-lost'));
  if(signal.aborted)abort();

  const queue=Object.freeze({
    submit(commands){
      guard();
      if(!Array.isArray(commands)||commands.length<1||commands.length>16)
        {close('invalid-submission');throw new TypeError('invalid command batch');}
      if(submissions>=maxSubmissions){close('submission-budget');throw new RangeError('submission budget exceeded');}
      submissions++;
      return sync(()=>raw.queue.submit(commands));
    },
    writeBuffer(buffer,offset,data,dataOffset=0,size){
      guard();
      const validData=data instanceof ArrayBuffer||
        (ArrayBuffer.isView(data)&&data.buffer instanceof ArrayBuffer);
      if(!owned.has(buffer)||!validData||!safe(offset,0,Number.MAX_SAFE_INTEGER)||offset%4!==0){
        close('invalid-write');throw new TypeError('invalid buffer write');
      }
      const unit=ArrayBuffer.isView(data)&&!(data instanceof DataView)?data.BYTES_PER_ELEMENT:1;
      const length=data.byteLength/unit;
      const n=size===undefined?length-dataOffset:size;
      if(!safe(dataOffset,0,length)||!safe(n,0,length-dataOffset)||
         (n*unit)%4!==0||offset+n*unit>buffer.size){
        close('invalid-write');throw new RangeError('invalid write range');
      }
      const bytes=n*unit;
      if(bytes>maxWriteBytes-writeBytes){close('write-budget');throw new RangeError('write budget exceeded');}
      writeBytes+=bytes;
      return sync(()=>raw.queue.writeBuffer(buffer,offset,data,dataOffset,n));
    },
    onSubmittedWorkDone(){return asyncCall(()=>raw.queue.onSubmittedWorkDone());}
  });
  const device={
    queue,
    createBuffer(desc){
      return sync(()=>{
        const {buffer}=ledger.allocate(desc);
        owned.add(buffer);
        return buffer;
      });
    }
  };
  for(const k of syncMethods)device[k]=(...args)=>sync(()=>raw[k](...args));
  for(const k of asyncMethods)device[k]=(...args)=>asyncCall(()=>raw[k](...args));
  // Upstream probeUnpack writes a per-device boolean cache. No raw device exposure.
  Object.defineProperty(device,'__unpackOk',{value:undefined,writable:true,enumerable:false});
  Object.seal(device);
  return {device,close:()=>close(),stats:()=>({...ledger.stats(),operations,submissions,writeBytes,reason,
    executionAllowed:false})};
}
