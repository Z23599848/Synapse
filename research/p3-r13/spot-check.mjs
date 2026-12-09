export const DEFAULT_ABS_TOL = 1e-4;
export const DEFAULT_REL_TOL = 1e-4;
export const MAX_VECTOR_DIM = 4096;

function canonicalize(value) {
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalize(v)).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    if (ArrayBuffer.isView(value)) {
      return canonicalize(Array.from(value));
    }
    const keys = Object.keys(value).sort();
    return `{${keys
      .filter((k) => value[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonicalize(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

async function sha256HexBytes(bytes) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Compare primary and verifier hidden-state activation vectors element-wise
 * within combined absolute and relative tolerance (`|p - v| <= absTol + relTol * max(|p|, |v|)`).
 * Non-finite elements are flagged as mismatches so poisoned NaN/Inf outputs trigger quarantine.
 */
export function compareHiddenVectors(
  primary,
  verifier,
  {absTol = DEFAULT_ABS_TOL, relTol = DEFAULT_REL_TOL} = {}
) {
  if (!Number.isFinite(absTol) || absTol < 0) {
    throw new RangeError(`Invalid absTol: ${absTol}`);
  }
  if (!Number.isFinite(relTol) || relTol < 0) {
    throw new RangeError(`Invalid relTol: ${relTol}`);
  }
  if (!primary || typeof primary.length !== 'number' || !verifier || typeof verifier.length !== 'number') {
    throw new TypeError('primary and verifier must be array-like numeric vectors');
  }
  if (primary.length === 0 || primary.length > MAX_VECTOR_DIM) {
    throw new RangeError(`Vector length out of range: ${primary.length}`);
  }
  if (primary.length !== verifier.length) {
    throw new RangeError(`Vector length mismatch: ${primary.length} vs ${verifier.length}`);
  }

  const mismatchedIndices = [];
  let maxAbsDiff = 0;
  let maxRelDiff = 0;
  let nonFinite = false;

  for (let i = 0; i < primary.length; i++) {
    const p = Number(primary[i]);
    const v = Number(verifier[i]);
    if (!Number.isFinite(p) || !Number.isFinite(v)) {
      nonFinite = true;
      maxAbsDiff = Infinity;
      maxRelDiff = Infinity;
      mismatchedIndices.push(i);
      continue;
    }
    const absDiff = Math.abs(p - v);
    const scale = Math.max(Math.abs(p), Math.abs(v));
    const relDiff = scale > 0 ? absDiff / scale : absDiff;
    if (absDiff > maxAbsDiff) maxAbsDiff = absDiff;
    if (relDiff > maxRelDiff) maxRelDiff = relDiff;
    const limit = absTol + relTol * scale;
    if (absDiff > limit) {
      mismatchedIndices.push(i);
    }
  }

  return {
    ok: mismatchedIndices.length === 0,
    len: primary.length,
    absTol,
    relTol,
    maxAbsDiff,
    maxRelDiff,
    nonFinite,
    mismatchedIndices
  };
}

/**
 * Deterministic SHA-256 digest of a float32 hidden-state vector.
 */
export async function hashHiddenVectorHex(hidden) {
  if (!hidden || typeof hidden.length !== 'number' || hidden.length === 0) {
    throw new TypeError('hidden must be a non-empty numeric vector');
  }
  const f32 = new Float32Array(hidden.length);
  for (let i = 0; i < hidden.length; i++) {
    f32[i] = Number(hidden[i]);
  }
  return sha256HexBytes(new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength));
}

/**
 * Canonical SHA-256 digest of spot-check mismatch evidence committed in WORKER_QUARANTINE.
 */
export async function sha256EvidenceHex(evidence) {
  if (!evidence || typeof evidence !== 'object') {
    throw new TypeError('evidence object required');
  }
  const canonical = canonicalize(evidence);
  const bytes = new TextEncoder().encode(canonical);
  return sha256HexBytes(bytes);
}
