import {decode64, digest, encode64, randomNonce} from '../identity/identity.mjs';
import {verifyProfile} from './profile.mjs';

export const E2EE_DOMAIN = 'synapse/p2/msg/v1';
export const MAX_PLAINTEXT_BYTES = 512;
export const MAX_ENVELOPE_BYTES = 1800;
export const MAX_TTL_MS = 86400000;

const subtle = () => globalThis.crypto.subtle;
const utf8 = new TextEncoder();
const utf8Decode = new TextDecoder('utf-8', {fatal: true});
const PEER_ID_RE = /^[A-Za-z0-9_-]{43}$/;
const NONCE_RE = /^[A-Za-z0-9_-]{22}$/;
const UTC_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const ECDSA_CURVE = {name: 'ECDSA', namedCurve: 'P-256'};
const ECDSA_ALG = {name: 'ECDSA', hash: 'SHA-256'};
const ECDH_CURVE = {name: 'ECDH', namedCurve: 'P-256'};
const ENVELOPE_FIELDS = [
  'v',
  'senderPeerId',
  'recipientPeerId',
  'msgId',
  'sentAtUtc',
  'expiresAtUtc',
  'ephemSpki',
  'iv',
  'ciphertext',
  'spki',
  'signature'
];

function check(ok, msg) {
  if (!ok) throw new Error(msg);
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

function decodeCiphertext64(value, maxBytes = 1024) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value) || value.length > 2048) {
    throw new Error('Invalid ciphertext base64url');
  }
  const raw = atob(value.replaceAll('-', '+').replaceAll('_', '/'));
  const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
  if (bytes.length < 17 || bytes.length > maxBytes || encode64(bytes) !== value) {
    throw new Error('Non-canonical or out-of-bounds ciphertext');
  }
  return bytes;
}

function buildAad(fields) {
  return utf8.encode(
    JSON.stringify([
      E2EE_DOMAIN,
      1,
      fields.senderPeerId,
      fields.recipientPeerId,
      fields.msgId,
      fields.sentAtUtc,
      fields.expiresAtUtc,
      fields.ephemSpki
    ])
  );
}

function signedPayloadBytes(fields, ctDigest) {
  return utf8.encode(
    JSON.stringify([
      E2EE_DOMAIN,
      1,
      fields.senderPeerId,
      fields.recipientPeerId,
      fields.msgId,
      fields.sentAtUtc,
      fields.expiresAtUtc,
      fields.ephemSpki,
      fields.iv,
      ctDigest
    ])
  );
}

async function deriveAesKey({ownEcdhPrivateKey, peerEcdhSpkiBytes, msgId, senderPeerId, recipientPeerId, usage}) {
  const peerPub = await subtle().importKey('spki', peerEcdhSpkiBytes, ECDH_CURVE, true, []);
  const sharedBits = await subtle().deriveBits({name: 'ECDH', public: peerPub}, ownEcdhPrivateKey, 256);
  const ikm = await subtle().importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
  return subtle().deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: utf8.encode(msgId),
      info: utf8.encode(`${E2EE_DOMAIN}|${senderPeerId}|${recipientPeerId}`)
    },
    ikm,
    {name: 'AES-GCM', length: 256},
    false,
    [usage]
  );
}

/**
 * Encrypt and sign a direct end-to-end encrypted message using ephemeral ECDH P-256 +
 * HKDF-SHA-256 + AES-256-GCM + ECDSA P-256 sender authentication.
 */
export async function encryptMessage({
  senderIdentity,
  recipientProfile,
  plaintext,
  msgId = randomNonce(),
  sentAtUtc = new Date().toISOString(),
  ttlMs = 300000
}) {
  check(senderIdentity && PEER_ID_RE.test(senderIdentity.peerId) && senderIdentity.privateKey, 'Valid senderIdentity required');
  const verifiedRecipient = await verifyProfile(recipientProfile);
  const recipientPeerId = verifiedRecipient.body.peerId;
  check(recipientPeerId !== senderIdentity.peerId, 'Cannot encrypt self-targeted envelope without distinct peer');
  check(NONCE_RE.test(msgId), 'Invalid msgId');

  if (typeof plaintext !== 'string' || plaintext.length === 0) {
    throw new TypeError('plaintext must be a non-empty string');
  }
  const ptBytes = utf8.encode(plaintext);
  if (ptBytes.byteLength > MAX_PLAINTEXT_BYTES) {
    throw new RangeError(`plaintext exceeds ${MAX_PLAINTEXT_BYTES} bytes`);
  }

  const sentMs = assertUtcIso(sentAtUtc, 'sentAtUtc');
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1000 || ttlMs > MAX_TTL_MS) {
    throw new RangeError(`ttlMs out of bounds [1000, ${MAX_TTL_MS}]`);
  }
  const expiresAtUtc = new Date(sentMs + ttlMs).toISOString();

  const ephem = await subtle().generateKey(ECDH_CURVE, false, ['deriveBits']);
  const ephemSpki = encode64(new Uint8Array(await subtle().exportKey('spki', ephem.publicKey)));
  const ivBytes = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const iv = encode64(ivBytes);

  const aesKey = await deriveAesKey({
    ownEcdhPrivateKey: ephem.privateKey,
    peerEcdhSpkiBytes: decode64(verifiedRecipient.body.encSpki, 91),
    msgId,
    senderPeerId: senderIdentity.peerId,
    recipientPeerId,
    usage: 'encrypt'
  });

  const aad = buildAad({
    senderPeerId: senderIdentity.peerId,
    recipientPeerId,
    msgId,
    sentAtUtc,
    expiresAtUtc,
    ephemSpki
  });

  const ctBuffer = await subtle().encrypt(
    {name: 'AES-GCM', iv: ivBytes, additionalData: aad},
    aesKey,
    ptBytes
  );
  const ctBytes = new Uint8Array(ctBuffer);
  const ciphertext = encode64(ctBytes);
  const ctDigest = await digest(ctBytes);

  const envelopeFields = {
    v: 1,
    senderPeerId: senderIdentity.peerId,
    recipientPeerId,
    msgId,
    sentAtUtc,
    expiresAtUtc,
    ephemSpki,
    iv,
    ciphertext
  };

  const signature = encode64(
    await subtle().sign(ECDSA_ALG, senderIdentity.privateKey, signedPayloadBytes(envelopeFields, ctDigest))
  );

  const envelope = {
    ...envelopeFields,
    spki: senderIdentity.spki,
    signature
  };
  check(utf8.encode(JSON.stringify(envelope)).byteLength <= MAX_ENVELOPE_BYTES, 'Envelope exceeds byte cap');
  return envelope;
}

/**
 * Strict schema check for an encrypted envelope (usable before proposing into Multi-Paxos).
 */
export function validateEnvelopeSchema(envelopeOrWire) {
  let e = envelopeOrWire;
  if (typeof envelopeOrWire === 'string') {
    check(utf8.encode(envelopeOrWire).byteLength <= MAX_ENVELOPE_BYTES, 'Envelope exceeds byte cap');
    e = JSON.parse(envelopeOrWire);
  } else {
    check(e && typeof e === 'object' && !Array.isArray(e), 'Envelope object required');
    check(utf8.encode(JSON.stringify(e)).byteLength <= MAX_ENVELOPE_BYTES, 'Envelope exceeds byte cap');
  }
  const keys = Object.keys(e);
  check(
    keys.length === ENVELOPE_FIELDS.length &&
      ENVELOPE_FIELDS.every((k) => Object.hasOwn(e, k)) &&
      e.v === 1,
    'Invalid envelope schema'
  );
  check(PEER_ID_RE.test(e.senderPeerId) && PEER_ID_RE.test(e.recipientPeerId), 'Invalid peer IDs');
  check(e.senderPeerId !== e.recipientPeerId, 'Self-loop envelope forbidden');
  check(NONCE_RE.test(e.msgId), 'Invalid msgId');
  const sentMs = assertUtcIso(e.sentAtUtc, 'sentAtUtc');
  const expMs = assertUtcIso(e.expiresAtUtc, 'expiresAtUtc');
  check(expMs > sentMs && expMs - sentMs <= MAX_TTL_MS, 'Invalid message TTL');
  decode64(e.ephemSpki, 91);
  decode64(e.iv, 12);
  decodeCiphertext64(e.ciphertext, MAX_PLAINTEXT_BYTES + 32);
  decode64(e.spki, 91);
  decode64(e.signature, 64);
  return e;
}

/**
 * Verify blocklist, recipient identity, expiry, deduplication, sender signature, and decrypt AEAD ciphertext.
 * Fails closed at every stage without mutating `dedupSet` on rejection.
 */
export async function decryptMessage({
  envelope,
  recipientIdentity,
  recipientEncPrivateKey,
  dedupSet,
  blocklist,
  now = Date.now()
}) {
  check(recipientIdentity && PEER_ID_RE.test(recipientIdentity.peerId), 'Valid recipientIdentity required');
  check(recipientEncPrivateKey, 'recipientEncPrivateKey required');
  const e = validateEnvelopeSchema(envelope);

  if (blocklist && typeof blocklist.isBlocked === 'function' && blocklist.isBlocked(e.senderPeerId)) {
    throw new Error(`sender-blocked: ${e.senderPeerId}`);
  }
  if (e.recipientPeerId !== recipientIdentity.peerId) {
    throw new Error('wrong-recipient');
  }
  const expMs = Date.parse(e.expiresAtUtc);
  if (expMs <= now) {
    throw new Error('message-expired');
  }

  const dedupKey = `${e.senderPeerId}:${e.msgId}`;
  if (dedupSet && dedupSet.has(dedupKey)) {
    throw new Error(`duplicate-message: ${dedupKey}`);
  }

  const spkiBytes = decode64(e.spki, 91);
  check((await digest(spkiBytes)) === e.senderPeerId, 'sender spki fingerprint mismatch');

  const verifyKey = await subtle().importKey('spki', spkiBytes, ECDSA_CURVE, true, ['verify']);
  const ctBytes = decodeCiphertext64(e.ciphertext, MAX_PLAINTEXT_BYTES + 32);
  const ctDigest = await digest(ctBytes);
  const sigBytes = decode64(e.signature, 64);

  const sigOk = await subtle().verify(
    ECDSA_ALG,
    verifyKey,
    sigBytes,
    signedPayloadBytes(e, ctDigest)
  );
  check(sigOk, 'Invalid message signature');

  const aesKey = await deriveAesKey({
    ownEcdhPrivateKey: recipientEncPrivateKey,
    peerEcdhSpkiBytes: decode64(e.ephemSpki, 91),
    msgId: e.msgId,
    senderPeerId: e.senderPeerId,
    recipientPeerId: e.recipientPeerId,
    usage: 'decrypt'
  });

  const ptBuf = await subtle().decrypt(
    {name: 'AES-GCM', iv: decode64(e.iv, 12), additionalData: buildAad(e)},
    aesKey,
    ctBytes
  );
  const plaintext = utf8Decode.decode(new Uint8Array(ptBuf));

  if (dedupSet) {
    dedupSet.add(dedupKey);
  }
  const envelopeDigest = await digest(utf8.encode(JSON.stringify(e)));

  return {
    senderPeerId: e.senderPeerId,
    recipientPeerId: e.recipientPeerId,
    msgId: e.msgId,
    sentAtUtc: e.sentAtUtc,
    expiresAtUtc: e.expiresAtUtc,
    plaintext,
    envelopeDigest
  };
}
