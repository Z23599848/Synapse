// P3-R05: offline structural preflight only. No GPU, parser delegation or inference.
const MiB = 1024 * 1024;
const MAX_FILE = 300 * MiB, MAX_HEADER = 256 * 1024;
const MAX_TENSORS = 512, MAX_RANK = 4, MAX_DIM = 65536;
const MAX_CONVERTED = 640 * MiB;
const DTYPE = Object.freeze({ BF16: 2, F32: 4 });
const own = (o,k) => Object.hasOwn(o,k);
const int = (n,min,max) => Number.isSafeInteger(n) && n >= min && n <= max;
const fail = message => { throw new Error(message); };

// Restricted JSON grammar, with duplicate decoded-key rejection before object creation.
// Only objects, arrays, strings and unsigned integer literals are needed by this profile.
function parseHeader(text) {
  let i = 0, nodes = 0;
  const string = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/y;
  const number = /(?:0|[1-9][0-9]*)/y;
  function ws() { while (i < text.length && /[ \t\r\n]/.test(text[i])) i++; }
  function take(c) { ws(); if (text[i] !== c) fail('invalid header JSON'); i++; }
  function readString() {
    ws(); string.lastIndex = i;
    const m = string.exec(text);
    if (!m) fail('invalid header string');
    i = string.lastIndex;
    return JSON.parse(m[0]);
  }
  function value(depth) {
    if (depth > 5 || ++nodes > 16384) fail('header complexity limit');
    ws(); const c = text[i];
    if (c === '{') {
      i++; const obj = Object.create(null);
      ws(); if (text[i] === '}') { i++; return obj; }
      while (true) {
        const k = readString();
        if (own(obj,k)) fail('duplicate header key: ' + k.slice(0,80));
        take(':'); obj[k] = value(depth+1);
        ws(); if (text[i] === '}') { i++; return obj; }
        take(',');
      }
    }
    if (c === '[') {
      i++; const arr = [];
      ws(); if (text[i] === ']') { i++; return arr; }
      while (true) {
        arr.push(value(depth+1));
        ws(); if (text[i] === ']') { i++; return arr; }
        take(',');
      }
    }
    if (c === '"') return readString();
    number.lastIndex = i;
    const m = number.exec(text);
    if (!m) fail('unsupported header JSON value');
    i = number.lastIndex;
    const n = Number(m[0]);
    if (!Number.isSafeInteger(n)) fail('unsafe header integer');
    return n;
  }
  if (text[0] !== '{') fail('header must begin with object');
  const obj = value(0);
  // Safetensors permits ASCII-space padding after JSON.
  if (!/^ *$/.test(text.slice(i))) fail('invalid header padding');
  return obj;
}

function shapeSize(shape) {
  if (!Array.isArray(shape) || !int(shape.length,1,MAX_RANK))
    fail('invalid tensor rank');
  let count = 1;
  for (const n of shape) {
    if (!int(n,1,MAX_DIM)) fail('invalid tensor dimension');
    count *= n;
    if (!int(count,1,MAX_FILE / 2)) fail('tensor element limit');
  }
  return count;
}
function validName(name) {
  return typeof name === 'string' && name.length <= 192 &&
    /^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*$/.test(name) &&
    !['__metadata__','__proto__','constructor','prototype'].includes(name);
}
function shapeEqual(a,b) { return a.length === b.length && a.every((n,i)=>n===b[i]); }

export function preflightSafetensors(buffer, expected, options) {
  if (!(buffer instanceof ArrayBuffer) || buffer.resizable === true ||
      !int(buffer.byteLength,9,MAX_FILE)) fail('invalid local buffer size');
  if (!int(options?.maxConvertedBytes,1,MAX_CONVERTED)) fail('invalid conversion budget');
  if (!(expected instanceof Map) || !int(expected.size,1,MAX_TENSORS)) fail('invalid expected inventory');
  const pins = new Map();
  for (const [name,spec] of expected) {
    if (!validName(name) || !spec || !own(DTYPE,spec.dtype)) fail('invalid expected tensor');
    shapeSize(spec.shape);
    pins.set(name,{dtype:spec.dtype,shape:[...spec.shape]});
  }
  const view = new DataView(buffer);
  const raw = view.getBigUint64(0,true);
  if (raw < 2n || raw > BigInt(MAX_HEADER) || raw > BigInt(buffer.byteLength-8))
    fail('header length out of bounds');
  const headerLength = Number(raw), base = 8 + headerLength, payload = buffer.byteLength - base;
  const text = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})
    .decode(new Uint8Array(buffer,8,headerLength));
  const header = parseHeader(text);
  const entries = Object.entries(header).filter(([k])=>k!=='__metadata__');
  if (!int(entries.length,1,MAX_TENSORS) || entries.length !== pins.size)
    fail('tensor inventory count mismatch');
  if (own(header,'__metadata__')) {
    const m = header.__metadata__;
    if (!m || Array.isArray(m) || typeof m !== 'object' ||
        Object.values(m).some(x=>typeof x!=='string')) fail('invalid metadata');
  }
  let convertedBytes = 0;
  const tensors = [];
  for (const [name,info] of entries) {
    if (!validName(name) || !pins.has(name)) fail('unexpected tensor');
    if (!info || Array.isArray(info) || typeof info!=='object' ||
        Object.keys(info).length!==3 || !own(info,'dtype') ||
        !own(info,'shape') || !own(info,'data_offsets') ||
        !own(DTYPE,info.dtype)) fail('invalid tensor descriptor');
    const count = shapeSize(info.shape), pin = pins.get(name);
    if (info.dtype !== pin.dtype || !shapeEqual(info.shape,pin.shape))
      fail('tensor does not match expected dtype/shape');
    const width = DTYPE[info.dtype], offsets = info.data_offsets;
    if (!Array.isArray(offsets) || offsets.length!==2 ||
        !int(offsets[0],0,payload) || !int(offsets[1],0,payload) ||
        offsets[1]-offsets[0] !== count*width) fail('invalid tensor byte offsets');
    if ((base+offsets[0])%width !== 0) fail('unaligned tensor');
    convertedBytes += count*4;
    if (convertedBytes > options.maxConvertedBytes) fail('conversion budget exceeded');
    tensors.push({name,dtype:info.dtype,shape:[...info.shape],start:offsets[0],end:offsets[1]});
  }
  tensors.sort((a,b)=>a.start-b.start);
  let cursor = 0;
  for (const t of tensors) {
    if (t.start!==cursor) fail('tensor payload gap or overlap');
    cursor=t.end;
  }
  if (cursor!==payload) fail('trailing tensor payload');
  return {status:'structurally-valid',executionAllowed:false,headerLength,
    payloadBytes:payload,convertedBytes,tensors};
}
