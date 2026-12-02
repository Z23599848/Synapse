// P3-R02 offline research. Only local, synthetic, finite Float32 tensors.
import { quantizeQ4, dequantQ4 } from './vendor/pooled/quant.js';
import { f32ToF16, f16ToF32 } from './vendor/pooled/gguf.js';
import { argmax } from './vendor/pooled/sampling.js';

const MAX_ELEMENTS = 65536;
function snapshot(values, block = 1) {
  if (!(values instanceof Float32Array) || values.length < 1 ||
      values.length > MAX_ELEMENTS || values.length % block !== 0 ||
      !(values.buffer instanceof ArrayBuffer)) throw new TypeError('invalid tensor shape');
  const copy = new Float32Array(values);
  for (const value of copy) if (!Number.isFinite(value)) throw new TypeError('nonfinite tensor');
  return copy;
}

export function greedyToken(logits) {
  return argmax(snapshot(logits));
}

// Q4_0 block: 32 values, 16 packed bytes, one binary16 scale.
// Reject blocks whose scale would underflow or overflow rather than silently corrupt them.
export function q4RoundTrip(values) {
  const data = snapshot(values, 32);
  for (let i = 0; i < data.length; i += 32) {
    let maxv = 0;
    for (let j = i; j < i + 32; j++)
      if (Math.abs(data[j]) > Math.abs(maxv)) maxv = data[j];
    const scale = f16ToF32(f32ToF16(maxv / -8 || 1));
    if (!Number.isFinite(scale) || scale === 0) throw new RangeError('unrepresentable Q4 scale');
  }
  const q = quantizeQ4(data);
  if (q.qs.length !== data.length / 2 || q.scales.length !== Math.ceil(data.length / 64))
    throw new Error('upstream quantisation shape');
  const decoded = dequantQ4(q, data.length);
  if (decoded.length !== data.length || decoded.some(x => !Number.isFinite(x)))
    throw new Error('invalid upstream output');
  return { packed: q.qs, scales: q.scales, decoded };
}
