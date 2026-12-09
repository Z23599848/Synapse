import {assertValidPeerId, isNoOp} from '../consensus/ballot.mjs';
import {verifyProfile} from './profile.mjs';
import {validateEnvelopeSchema} from './e2ee.mjs';
import {verifyAbuseReport} from './abuse.mjs';

export const SOCIAL_OPS = Object.freeze(['PROFILE_PUBLISH', 'MAILBOX_POST', 'MAILBOX_ACK', 'ABUSE_REPORT']);
export const MAX_PER_RECIPIENT_MAILBOX = 32;

const NONCE_RE = /^[A-Za-z0-9_-]{22}$/;

/**
 * Deterministic Multi-Paxos state-machine reducer for replicated profiles,
 * encrypted offline mailboxes, message acknowledgements, and signed abuse reports (`STO-002`, `SOC-001`, `SOC-002`).
 *
 * Mailboxes never store plaintext; only opaque AES-256-GCM envelopes bounded by TTL and quota.
 */
export function applySocialMailboxLog(committedEntries, {now = Date.now()} = {}) {
  if (!Array.isArray(committedEntries)) {
    throw new TypeError('committedEntries must be an array');
  }

  const profiles = new Map(); // peerId -> signedProfile
  const mailboxes = new Map(); // recipientPeerId -> Map<msgKey, {slot, envelope}>
  const seenMsgs = new Set(); // `${senderPeerId}:${msgId}`
  const ackedMsgs = new Set(); // `${recipientPeerId}:${msgId}`
  const reports = new Map(); // reportKey -> report
  const outcomes = new Map();

  for (const entry of committedEntries) {
    if (!entry || entry.isNoOp || isNoOp(entry.value)) {
      continue;
    }
    const cmd = entry.value;
    if (!cmd || typeof cmd !== 'object' || !SOCIAL_OPS.includes(cmd.op)) {
      throw new Error(`Unsupported social mailbox op: ${String(cmd?.op)}`);
    }

    if (cmd.op === 'PROFILE_PUBLISH') {
      const profile = cmd.profile;
      const peerId = profile?.body?.peerId;
      assertValidPeerId(peerId, 'peerId');
      const seq = profile?.body?.seq;
      if (!Number.isSafeInteger(seq) || seq < 1) {
        throw new RangeError('profile seq must be >= 1');
      }
      const prev = profiles.get(peerId);
      if (prev && prev.body.seq >= seq) {
        outcomes.set(entry.slot, {
          applied: false,
          reason: 'stale-profile-seq',
          peerId,
          profile: prev
        });
        continue;
      }
      profiles.set(peerId, profile);
      outcomes.set(entry.slot, {
        applied: true,
        reason: 'profile-published',
        peerId,
        seq
      });
      continue;
    }

    if (cmd.op === 'MAILBOX_POST') {
      const env = validateEnvelopeSchema(cmd.envelope);
      const dedupKey = `${env.senderPeerId}:${env.msgId}`;
      if (seenMsgs.has(dedupKey)) {
        outcomes.set(entry.slot, {
          applied: false,
          reason: 'duplicate-message',
          msgId: env.msgId
        });
        continue;
      }

      const recipientBox = mailboxes.get(env.recipientPeerId) ?? new Map();
      // Evict expired messages before enforcing per-recipient quota.
      for (const [k, item] of recipientBox.entries()) {
        if (Date.parse(item.envelope.expiresAtUtc) <= now) {
          recipientBox.delete(k);
        }
      }
      if (recipientBox.size >= MAX_PER_RECIPIENT_MAILBOX) {
        outcomes.set(entry.slot, {
          applied: false,
          reason: 'mailbox-full',
          recipientPeerId: env.recipientPeerId
        });
        continue;
      }

      seenMsgs.add(dedupKey);
      const ackKey = `${env.recipientPeerId}:${env.msgId}`;
      if (!ackedMsgs.has(ackKey)) {
        recipientBox.set(ackKey, {slot: entry.slot, envelope: env});
        mailboxes.set(env.recipientPeerId, recipientBox);
      }
      outcomes.set(entry.slot, {
        applied: true,
        reason: 'posted',
        recipientPeerId: env.recipientPeerId,
        msgId: env.msgId
      });
      continue;
    }

    if (cmd.op === 'MAILBOX_ACK') {
      assertValidPeerId(cmd.recipientPeerId, 'recipientPeerId');
      if (typeof cmd.msgId !== 'string' || !NONCE_RE.test(cmd.msgId)) {
        throw new TypeError('Invalid msgId in MAILBOX_ACK');
      }
      const ackKey = `${cmd.recipientPeerId}:${cmd.msgId}`;
      if (ackedMsgs.has(ackKey)) {
        outcomes.set(entry.slot, {
          applied: false,
          reason: 'already-acked',
          msgId: cmd.msgId
        });
        continue;
      }
      ackedMsgs.add(ackKey);
      const recipientBox = mailboxes.get(cmd.recipientPeerId);
      const removed = recipientBox ? recipientBox.delete(ackKey) : false;
      outcomes.set(entry.slot, {
        applied: true,
        reason: removed ? 'acked-and-removed' : 'acked',
        recipientPeerId: cmd.recipientPeerId,
        msgId: cmd.msgId
      });
      continue;
    }

    if (cmd.op === 'ABUSE_REPORT') {
      const report = cmd.report;
      const b = report?.body;
      assertValidPeerId(b?.reporterPeerId, 'reporterPeerId');
      assertValidPeerId(b?.accusedPeerId, 'accusedPeerId');
      const rKey = `${b.reporterPeerId}:${b.accusedPeerId}:${b.evidenceDigest}`;
      if (reports.has(rKey)) {
        outcomes.set(entry.slot, {
          applied: false,
          reason: 'duplicate-report',
          key: rKey
        });
        continue;
      }
      reports.set(rKey, report);
      outcomes.set(entry.slot, {
        applied: true,
        reason: 'report-recorded',
        key: rKey
      });
    }
  }

  return {profiles, mailboxes, ackedMsgs, reports, outcomes};
}

/**
 * Replicated Multi-Paxos social profile, encrypted offline mailbox, and abuse-report coordinator.
 */
export class PaxosSocialMailbox {
  constructor({node}) {
    if (!node || typeof node.propose !== 'function' || typeof node.committedLog !== 'function') {
      throw new TypeError('MultiPaxosNode required');
    }
    this.node = node;
  }

  replay({now = Date.now()} = {}) {
    return applySocialMailboxLog(this.node.committedLog({includeNoOp: true}), {now});
  }

  async publishProfile(signedProfile) {
    const verified = await verifyProfile(signedProfile);
    const {slot} = await this.node.propose({
      op: 'PROFILE_PUBLISH',
      profile: verified
    });
    const {outcomes} = this.replay();
    return {slot, ...(outcomes.get(slot) ?? {applied: false, reason: 'unknown-outcome'})};
  }

  async postEncryptedMessage(envelope) {
    const valid = validateEnvelopeSchema(envelope);
    const {slot} = await this.node.propose({
      op: 'MAILBOX_POST',
      envelope: valid
    });
    const {outcomes} = this.replay();
    return {slot, ...(outcomes.get(slot) ?? {applied: false, reason: 'unknown-outcome'})};
  }

  async ackMessage({recipientPeerId, msgId, ackedAt = Date.now()}) {
    assertValidPeerId(recipientPeerId, 'recipientPeerId');
    const {slot} = await this.node.propose({
      op: 'MAILBOX_ACK',
      recipientPeerId,
      msgId,
      ackedAt
    });
    const {outcomes} = this.replay();
    return {slot, ...(outcomes.get(slot) ?? {applied: false, reason: 'unknown-outcome'})};
  }

  async submitAbuseReport(signedReport) {
    const verified = await verifyAbuseReport(signedReport);
    const {slot} = await this.node.propose({
      op: 'ABUSE_REPORT',
      report: verified
    });
    const {outcomes} = this.replay();
    return {slot, ...(outcomes.get(slot) ?? {applied: false, reason: 'unknown-outcome'})};
  }

  getProfile(peerId) {
    assertValidPeerId(peerId, 'peerId');
    return this.replay().profiles.get(peerId) ?? null;
  }

  fetchInbox(recipientPeerId, {now = Date.now()} = {}) {
    assertValidPeerId(recipientPeerId, 'recipientPeerId');
    const box = this.replay({now}).mailboxes.get(recipientPeerId);
    if (!box) return [];
    return [...box.values()]
      .filter((item) => Date.parse(item.envelope.expiresAtUtc) > now)
      .map((item) => item.envelope);
  }

  listReports() {
    const {reports} = this.replay();
    return [...reports.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([, v]) => v);
  }

  snapshot({now = Date.now()} = {}) {
    const {profiles, mailboxes, ackedMsgs, reports} = this.replay({now});
    return {
      profiles: [...profiles.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([, p]) => p),
      mailboxes: [...mailboxes.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([peerId, box]) => ({
          recipientPeerId: peerId,
          envelopes: [...box.values()].map((item) => item.envelope)
        })),
      ackedMsgs: [...ackedMsgs].sort(),
      reports: [...reports.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([, r]) => r)
    };
  }
}
