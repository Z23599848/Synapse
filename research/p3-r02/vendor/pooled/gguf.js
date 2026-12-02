const _f16buf = new Float32Array(1), _f16u32 = new Uint32Array(_f16buf.buffer);
export function f32ToF16(v) {
  // IEEE f32 -> f16 bits, round to nearest with ties rounded up (away from
  // zero in magnitude), not ties-to-even like the GPU's pack2x16float. The scratch views are hoisted:
  // this is called once per element of every wire frame and every quantized block.
  _f16buf[0] = v;
  const x = _f16u32[0];
  const sign = (x >>> 16) & 0x8000;
  let e = (x >>> 23) & 0xff, m = x & 0x7fffff;
  if (e === 0xff) return sign | 0x7c00 | (m ? 0x200 : 0);
  e = e - 127 + 15;
  if (e >= 0x1f) return sign | 0x7c00;
  if (e <= 0) {
    if (e < -10) return sign;
    m = (m | 0x800000) >> (1 - e);
    return sign | ((m + 0x1000) >> 13);
  }
  // '+' not '|': a mantissa that rounds up to 0x400 must CARRY into the
  // exponent. With '|' the carry was dropped whenever the exponent's low bit
  // was already set, silently halving ~0.03% of all values (e.g. -1.99999 -> -1).
  return sign | ((e << 10) + ((m + 0x1000) >> 13));
}

export function f16ToF32(h) {
  const s = (h & 0x8000) ? -1 : 1, e = (h >> 10) & 0x1f, m = h & 0x3ff;
  if (e === 0) return s * m * 2 ** -24;
  if (e === 31) return m ? NaN : s * Infinity;
  return s * (1 + m / 1024) * 2 ** (e - 15);
}

