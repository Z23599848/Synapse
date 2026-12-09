// Reference kernels: fixed, audited functions selected by name. Jobs never supply code.
// Each kernel receives {input: Uint8Array, signal: AbortSignal} and returns a Uint8Array.

export const REFERENCE_KERNEL_LIMITS = Object.freeze({
  'sum-u8': Object.freeze({maxInputBytes: 32768}),
  'hold-until-abort': Object.freeze({maxInputBytes: 4})
});

function abortError(signal) {
  const e = new Error(`aborted:${String(signal.reason)}`);
  e.name = 'AbortError';
  e.reason = signal.reason;
  return e;
}

export const REFERENCE_KERNELS = new Map([
  [
    'sum-u8',
    async ({input, signal}) => {
      if (signal.aborted) throw abortError(signal);
      let sum = 0;
      for (const b of input) sum = (sum + b) >>> 0;
      const out = new Uint8Array(4);
      new DataView(out.buffer).setUint32(0, sum, false);
      return out;
    }
  ],
  [
    // Holds for the requested milliseconds (big-endian uint32 input) or until aborted.
    'hold-until-abort',
    ({input, signal}) =>
      new Promise((resolve, reject) => {
        if (signal.aborted) return reject(abortError(signal));
        const ms = input.length === 4 ? new DataView(input.buffer, input.byteOffset, 4).getUint32(0, false) : 0;
        const timer = setTimeout(() => {
          signal.removeEventListener('abort', onAbort);
          resolve(Uint8Array.of(1));
        }, ms);
        const onAbort = () => {
          clearTimeout(timer);
          reject(abortError(signal));
        };
        signal.addEventListener('abort', onAbort, {once: true});
      })
  ]
]);
