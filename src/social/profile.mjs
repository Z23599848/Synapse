import {decode64, digest, encode64} from '../identity/identity.mjs';

export const PROFILE_DOMAIN = 'synapse/p2/profile/v1';
export const MAX_PROFILE_BYTES = 1800;
export const MAX_DISPLAY_NAME = 48;
export const MAX_BIO = 240;

const subtle = () => globalThis.crypto.subtle;
const utf8 = new TextEncoder();
const PEER_ID_RE = /^[A-Za-z0-9_-]{43}$/;
const UTC_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const ECDSA_CURVE = {name: 'ECDSA', namedCurve: 'P-256'};
const ECDSA_ALG = {name: 'ECDSA', hash: 'SHA-256'};
const ECDH_CURVE = {name: 'ECDH', namedCurve: 'P-256'};
const BODY_FIELDS = ['peerId', 'displayName', 'bio', 'encSpki', 'seq', 'updatedAtUtc'];

function check(ok, msg) {
  if (!ok) throw new Error(msg);
}

function assertCleanText(value, label, minLen, maxLen) {
  if (typeof value !== 'string' || value.length < minLen || value.length > maxLen) {
    throw new TypeError(`${label} length must be within [${minLen}, ${maxLen}]`);
  }
  if (/[\r\n\0]/.test(value)) {
    throw new TypeError(`${label} contains invalid control characters`);
  }
}

function assertUtcIso(value, label) {
  if (typeof value !== 'string' || !UTC_ISO_RE.test(value)) {
    throw new TypeError(`Invalid ${label}`);
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== value) {
    throw new TypeError(`Non-canonical ${label}`);
  }
  return ms;
}

function canonicalProfileBytes(body) {
  return utf8.encode(
    JSON.stringify([
      PROFILE_DOMAIN,
      1,
      body.peerId,
      body.displayName,
      body.bio,
      body.encSpki,
      body.seq,
      body.updatedAtUtc
    ])
  );
}

/**
 * Generate an extractable-public / non-extractable-private ECDH P-256 encryption keypair.
 */
export async function createEncryptionKeypair() {
  const {privateKey, publicKey} = await subtle().generateKey(ECDH_CURVE, false, ['deriveBits']);
  const spki = new Uint8Array(await subtle().exportKey('spki', publicKey));
  return Object.freeze({
    privateKey,
    publicKey,
    encSpki: encode64(spki)
  });
}

/**
 * Sign a user profile binding identity PeerId, display name, bio, ECDH SPKI, and monotonic seq.
 */
export async function signProfile(
  identity,
  {displayName, bio = '', encSpki, seq, updatedAtUtc = new Date().toISOString()}
) {
  check(identity && PEER_ID_RE.test(identity.peerId) && identity.privateKey, 'Valid identity required');
  assertCleanText(displayName, 'displayName', 1, MAX_DISPLAY_NAME);
  assertCleanText(bio, 'bio', 0, MAX_BIO);
  decode64(encSpki, 91);
  if (!Number.isSafeInteger(seq) || seq < 1) {
    throw new RangeError('seq must be a positive safe integer');
  }
  assertUtcIso(updatedAtUtc, 'updatedAtUtc');

  // Verify encSpki parses cleanly as a P-256 ECDH public key before signing.
  await subtle().importKey('spki', decode64(encSpki, 91), ECDH_CURVE, true, []);

  const body = {
    peerId: identity.peerId,
    displayName,
    bio,
    encSpki,
    seq,
    updatedAtUtc
  };
  const signature = encode64(await subtle().sign(ECDSA_ALG, identity.privateKey, canonicalProfileBytes(body)));
  const profile = {v: 1, body, spki: identity.spki, signature};
  const byteLen = utf8.encode(JSON.stringify(profile)).byteLength;
  check(byteLen <= MAX_PROFILE_BYTES, `Profile exceeds ${MAX_PROFILE_BYTES} bytes`);
  return profile;
}

/**
 * Fail-closed verification of a signed profile object or JSON wire string.
 */
export async function verifyProfile(profileOrWire, {expectedPeerId, minSeq = 1} = {}) {
  let obj = profileOrWire;
  if (typeof profileOrWire === 'string') {
    check(utf8.encode(profileOrWire).byteLength <= MAX_PROFILE_BYTES, 'Profile exceeds byte cap');
    obj = JSON.parse(profileOrWire);
  } else {
    check(obj && typeof obj === 'object' && !Array.isArray(obj), 'Profile object required');
    check(utf8.encode(JSON.stringify(obj)).byteLength <= MAX_PROFILE_BYTES, 'Profile exceeds byte cap');
  }

  const keys = Object.keys(obj);
  check(
    keys.length === 4 &&
      obj.v === 1 &&
      Object.hasOwn(obj, 'body') &&
      typeof obj.spki === 'string' &&
      typeof obj.signature === 'string',
    'Invalid profile envelope'
  );

  const b = obj.body;
  check(
    b &&
      typeof b === 'object' &&
      !Array.isArray(b) &&
      Object.keys(b).length === BODY_FIELDS.length &&
      BODY_FIELDS.every((k) => Object.hasOwn(b, k)),
    'Invalid profile body'
  );
  check(PEER_ID_RE.test(b.peerId), 'Invalid peerId');
  if (expectedPeerId !== undefined) {
    check(b.peerId === expectedPeerId, 'expectedPeerId mismatch');
  }
  assertCleanText(b.displayName, 'displayName', 1, MAX_DISPLAY_NAME);
  assertCleanText(b.bio, 'bio', 0, MAX_BIO);
  const encSpkiBytes = decode64(b.encSpki, 91);
  if (!Number.isSafeInteger(b.seq) || b.seq < minSeq) {
    throw new Error(`stale or invalid profile seq (${b.seq} < ${minSeq})`);
  }
  assertUtcIso(b.updatedAtUtc, 'updatedAtUtc');

  const spkiBytes = decode64(obj.spki, 91);
  check((await digest(spkiBytes)) === b.peerId, 'Untrusted profile spki fingerprint');

  const verifyKey = await subtle().importKey('spki', spkiBytes, ECDSA_CURVE, true, ['verify']);
  const sigBytes = decode64(obj.signature, 64);
  const ok = await subtle().verify(ECDSA_ALG, verifyKey, sigBytes, canonicalProfileBytes(b));
  check(ok, 'Invalid profile signature');

  await subtle().importKey('spki', encSpkiBytes, ECDH_CURVE, true, []);
  return {
    v: 1,
    body: {...b},
    spki: obj.spki,
    signature: obj.signature
  };
}
