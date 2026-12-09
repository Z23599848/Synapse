// P3-R04: local-only artifact integrity verification. No inference or network.
// Inputs and pins must originate from separately trusted local control paths.
const MiB = 1024 * 1024;
const CAPS = Object.freeze({
  'model.safetensors': 300 * MiB,
  'config.json': 64 * 1024,
  'tokenizer.json': 16 * MiB,
});
const NAMES = Object.keys(CAPS);
const HARD_TOTAL = 320 * MiB;
const blobSize = Object.getOwnPropertyDescriptor(Blob.prototype, 'size').get;
const readBlob = Blob.prototype.arrayBuffer;
const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
const integer = (v, max) => Number.isSafeInteger(v) && v >= 1 && v <= max;

function snapshotPins(pins) {
  if (pins?.schema !== 1 || pins.status !== 'approved-for-verification' ||
      typeof pins.repository !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(pins.repository) ||
      pins.repository.length > 256 || !/^[0-9a-f]{40}$/.test(pins.revision) ||
      !Array.isArray(pins.artifacts) || pins.artifacts.length !== NAMES.length)
    throw new TypeError('complete trusted verification pins required');
  const result = new Map();
  for (const item of pins.artifacts) {
    if (!item || !Object.hasOwn(CAPS, item.path) || result.has(item.path) ||
        !integer(item.bytes, CAPS[item.path]) || typeof item.sha256 !== 'string' ||
        !/^[0-9a-f]{64}$/.test(item.sha256)) throw new TypeError('invalid artifact pin');
    result.set(item.path, { bytes: item.bytes, sha256: item.sha256 });
  }
  return { repository: pins.repository, revision: pins.revision, artifacts: result };
}

export async function verifyLocalArtifacts(pins, files, options) {
  if (options?.consent !== true || !(options.signal instanceof AbortSignal) ||
      !integer(options.maxBytes, HARD_TOTAL)) throw new TypeError('local consent, signal and byte budget required');
  const { signal, maxBytes } = options;
  signal.throwIfAborted();
  const trusted = snapshotPins(pins);
  if (!(files instanceof Map) || files.size !== NAMES.length) throw new TypeError('exact artifact set required');
  const work = [];
  let total = 0;
  // Validate all lengths and reserve the aggregate input budget before any read.
  for (const path of NAMES) {
    const pin = trusted.artifacts.get(path), blob = files.get(path);
    if (!(blob instanceof Blob)) throw new TypeError('local Blob required: ' + path);
    if (blobSize.call(blob) !== pin.bytes) throw new RangeError('artifact length mismatch: ' + path);
    total += pin.bytes;
    if (total > maxBytes) throw new RangeError('artifact byte budget exceeded');
    work.push({ path, blob, ...pin });
  }
  const buffers = new Map();
  for (const { path, blob, bytes, sha256 } of work) {
    signal.throwIfAborted();
    const buffer = await readBlob.call(blob);
    signal.throwIfAborted();
    if (buffer.byteLength !== bytes) throw new RangeError('artifact read length mismatch: ' + path);
    const digest = hex(await crypto.subtle.digest('SHA-256', buffer));
    signal.throwIfAborted();
    if (digest !== sha256) throw new Error('artifact digest mismatch: ' + path);
    buffers.set(path, buffer);
  }
  // Only complete success returns bytes. Consumers must not mutate these buffers.
  // This is not permission to parse, execute or delegate a model.
  return { status: 'verified-artifacts', executionAllowed: false,
    repository: trusted.repository, revision: trusted.revision, totalBytes: total, buffers };
}
