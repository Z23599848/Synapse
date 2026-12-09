import {decode64, digest, encode64} from '../identity/identity.mjs';

export const REPORT_DOMAIN = 'synapse/p2/abuse-report/v1';
export const ABUSE_REASONS = Object.freeze(['spam', 'harassment', 'impersonation', 'tamper']);
export const MAX_REPORT_BYTES = 800;

const subtle = () => globalThis.crypto.subtle;
const utf8 = new TextEncoder();
const PEER_ID_RE = /^[A-Za-z0-9_-]{43}$/;
const DIGEST_RE = /^[A-Za-z0-9_-]{43}$|^[a-f0-9]{64}$/;
const UTC_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const ECDSA_CURVE = {name: 'ECDSA', namedCurve: 'P-256'};
const ECDSA_ALG = {name: 'ECDSA', hash: 'SHA-256'};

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

/**
 * Local user-controlled peer blocklist (`SOC-002`).
 */
export class Blocklist {
  #blocked = new Map();

  block(peerId, reason = 'user-blocked', {selfPeerId, now = Date.now()} = {}) {
    check(PEER_ID_RE.test(peerId), 'Invalid peerId');
    if (selfPeerId !== undefined) {
      check(peerId !== selfPeerId, 'Cannot block self');
    }
    if (typeof reason !== 'string' || reason.length === 0 || reason.length > 96 || /[\r\n\0]/.test(reason)) {
      throw new TypeError('Invalid block reason');
    }
    const rec = {peerId, reason, blockedAt: now};
    this.#blocked.set(peerId, rec);
    return rec;
  }

  unblock(peerId) {
    return this.#blocked.delete(peerId);
  }

  isBlocked(peerId) {
    return this.#blocked.has(peerId);
  }

  list() {
    return [...this.#blocked.values()].sort((a, b) => a.peerId.localeCompare(b.peerId));
  }

  serialize() {
    return this.list();
  }

  static restore(entries) {
    const bl = new Blocklist();
    if (!Array.isArray(entries)) {
      throw new TypeError('Blocklist entries array required');
    }
    for (const item of entries) {
      bl.block(item.peerId, item.reason, {now: item.blockedAt});
    }
    return bl;
  }
}

/**
 * Per-sender sliding-window rate limiter preventing spam floods (`SOC-002`).
 */
export class SenderRateLimiter {
  #windows = new Map();

  constructor({maxMessages = 10, windowMs = 60000} = {}) {
    if (!Number.isSafeInteger(maxMessages) || maxMessages < 1 || maxMessages > 1000) {
      throw new RangeError('maxMessages must be in [1, 1000]');
    }
    if (!Number.isSafeInteger(windowMs) || windowMs < 1000 || windowMs > 86400000) {
      throw new RangeError('windowMs must be in [1000, 86400000]');
    }
    this.maxMessages = maxMessages;
    this.windowMs = windowMs;
  }

  allow(senderPeerId, now = Date.now()) {
    check(PEER_ID_RE.test(senderPeerId), 'Invalid senderPeerId');
    const cutoff = now - this.windowMs;
    const prev = this.#windows.get(senderPeerId) ?? [];
    const active = prev.filter((ts) => ts > cutoff);
    if (active.length >= this.maxMessages) {
      this.#windows.set(senderPeerId, active);
      return {allowed: false, count: active.length, remaining: 0};
    }
    active.push(now);
    this.#windows.set(senderPeerId, active);
    return {
      allowed: true,
      count: active.length,
      remaining: this.maxMessages - active.length
    };
  }
}

function canonicalReportBytes(body) {
  return utf8.encode(
    JSON.stringify([
      REPORT_DOMAIN,
      1,
      body.reporterPeerId,
      body.accusedPeerId,
      body.reason,
      body.evidenceDigest,
      body.createdAtUtc
    ])
  );
}

/**
 * Sign a privacy-preserving abuse report referencing only `evidenceDigest` (never plaintext).
 */
export async function signAbuseReport(
  reporterIdentity,
  {accusedPeerId, reason, evidenceDigest, createdAtUtc = new Date().toISOString()}
) {
  check(reporterIdentity && PEER_ID_RE.test(reporterIdentity.peerId) && reporterIdentity.privateKey, 'Valid reporterIdentity required');
  check(PEER_ID_RE.test(accusedPeerId), 'Invalid accusedPeerId');
  check(reporterIdentity.peerId !== accusedPeerId, 'Cannot submit self-targeted abuse report');
  check(ABUSE_REASONS.includes(reason), `Unsupported abuse reason: ${String(reason)}`);
  check(typeof evidenceDigest === 'string' && DIGEST_RE.test(evidenceDigest), 'Invalid evidenceDigest');
  assertUtcIso(createdAtUtc, 'createdAtUtc');

  const body = {
    reporterPeerId: reporterIdentity.peerId,
    accusedPeerId,
    reason,
    evidenceDigest,
    createdAtUtc
  };
  const signature = encode64(await subtle().sign(ECDSA_ALG, reporterIdentity.privateKey, canonicalReportBytes(body)));
  const report = {v: 1, body, spki: reporterIdentity.spki, signature};
  check(utf8.encode(JSON.stringify(report)).byteLength <= MAX_REPORT_BYTES, 'Abuse report exceeds byte cap');
  return report;
}

/**
 * Fail-closed verification of a signed abuse report.
 */
export async function verifyAbuseReport(reportOrWire) {
  let r = reportOrWire;
  if (typeof reportOrWire === 'string') {
    check(utf8.encode(reportOrWire).byteLength <= MAX_REPORT_BYTES, 'Abuse report exceeds byte cap');
    r = JSON.parse(reportOrWire);
  } else {
    check(r && typeof r === 'object' && !Array.isArray(r), 'Report object required');
    check(utf8.encode(JSON.stringify(r)).byteLength <= MAX_REPORT_BYTES, 'Abuse report exceeds byte cap');
  }

  check(
    Object.keys(r).length === 4 &&
      r.v === 1 &&
      Object.hasOwn(r, 'body') &&
      typeof r.spki === 'string' &&
      typeof r.signature === 'string',
    'Invalid abuse report envelope'
  );
  const b = r.body;
  const fields = ['reporterPeerId', 'accusedPeerId', 'reason', 'evidenceDigest', 'createdAtUtc'];
  check(
    b &&
      typeof b === 'object' &&
      !Array.isArray(b) &&
      Object.keys(b).length === fields.length &&
      fields.every((k) => Object.hasOwn(b, k)),
    'Invalid abuse report body'
  );
  check(PEER_ID_RE.test(b.reporterPeerId) && PEER_ID_RE.test(b.accusedPeerId), 'Invalid peer IDs');
  check(b.reporterPeerId !== b.accusedPeerId, 'Self-targeted abuse report forbidden');
  check(ABUSE_REASONS.includes(b.reason), 'Invalid abuse reason');
  check(DIGEST_RE.test(b.evidenceDigest), 'Invalid evidenceDigest');
  assertUtcIso(b.createdAtUtc, 'createdAtUtc');

  const spkiBytes = decode64(r.spki, 91);
  check((await digest(spkiBytes)) === b.reporterPeerId, 'Untrusted reporter spki');
  const key = await subtle().importKey('spki', spkiBytes, ECDSA_CURVE, true, ['verify']);
  const ok = await subtle().verify(ECDSA_ALG, key, decode64(r.signature, 64), canonicalReportBytes(b));
  check(ok, 'Invalid abuse report signature');

  return {v: 1, body: {...b}, spki: r.spki, signature: r.signature};
}
