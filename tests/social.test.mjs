import test from 'node:test';
import assert from 'node:assert/strict';
import {createIdentity, randomNonce} from '../src/identity/identity.mjs';
import {PeerLab} from '../src/transport/session.mjs';
import {createAuthenticatedMultiPaxos} from '../src/consensus/peerlab-bridge.mjs';
import {createEncryptionKeypair, signProfile, verifyProfile} from '../src/social/profile.mjs';
import {decryptMessage, encryptMessage} from '../src/social/e2ee.mjs';
import {Blocklist, SenderRateLimiter, signAbuseReport, verifyAbuseReport} from '../src/social/abuse.mjs';
import {MemorySocialStore} from '../src/social/storage.mjs';
import {PaxosSocialMailbox} from '../src/social/paxos-mailbox.mjs';

class MockChannel extends EventTarget {
  readyState = 'connecting';
  bufferedAmount = 0;
  label = 'synapse-p1';
  ordered = true;
  maxRetransmits = null;
  maxPacketLifeTime = null;
  other = null;
  send(data) {
    queueMicrotask(() => {
      if (this.readyState === 'open' && this.other?.readyState === 'open') {
        this.other.dispatchEvent(new MessageEvent('message', {data}));
      }
    });
  }
  close() {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.dispatchEvent(new Event('close'));
    if (this.other && this.other.readyState !== 'closed') {
      const peer = this.other;
      queueMicrotask(() => peer.close());
    }
  }
  open() {
    this.readyState = 'open';
    this.dispatchEvent(new Event('open'));
  }
}

class MockPC extends EventTarget {
  iceGatheringState = 'complete';
  connectionState = 'new';
  dc = null;
  createDataChannel(label) {
    this.dc = new MockChannel();
    this.dc.label = label;
    return this.dc;
  }
  async createOffer() { return {type: 'offer', sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n'}; }
  async createAnswer() { return {type: 'answer', sdp: 'v=0\r\no=- 2 2 IN IP4 127.0.0.1\r\n'}; }
  async setLocalDescription(d) { this.localDescription = d; }
  async setRemoteDescription(d) { this.remoteDescription = d; }
  close() { this.connectionState = 'closed'; this.dc?.close(); }
}

async function connectPair(t, idA, idB) {
  const pcA = new MockPC();
  const pcB = new MockPC();
  const peerA = new PeerLab(idA, idB.peerId, {pcFactory: () => pcA});
  const peerB = new PeerLab(idB, idA.peerId, {pcFactory: () => pcB});
  t.after(() => { peerA.close(); peerB.close(); });
  const offer = await peerA.offer();
  const answer = await peerB.answer(offer);
  await peerA.accept(answer);
  const chA = pcA.dc;
  const chB = new MockChannel();
  chA.other = chB;
  chB.other = chA;
  const ev = new Event('datachannel');
  ev.channel = chB;
  pcB.dispatchEvent(ev);
  chA.open();
  chB.open();
  for (let i = 0; i < 40; i++) {
    if (peerA.state === 'ready' && peerB.state === 'ready') break;
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.equal(peerA.state, 'ready');
  assert.equal(peerB.state, 'ready');
  return {peerA, peerB};
}

test('SOC-001 signed profiles verify cleanly and reject tamper and monotonic seq rollback', async () => {
  const alice = await createIdentity();
  const enc = await createEncryptionKeypair();
  const profile = await signProfile(alice, {
    displayName: 'Alice',
    bio: 'Browser-native P2P engineer',
    encSpki: enc.encSpki,
    seq: 2
  });

  const verified = await verifyProfile(profile, {expectedPeerId: alice.peerId, minSeq: 2});
  assert.equal(verified.body.displayName, 'Alice');
  assert.equal(verified.body.seq, 2);

  // Tamper bio
  const tampered = structuredClone(profile);
  tampered.body.bio = 'Tampered bio';
  await assert.rejects(() => verifyProfile(tampered), /Invalid profile signature/);

  // Stale seq
  await assert.rejects(() => verifyProfile(profile, {minSeq: 3}), /stale or invalid profile seq/);
});

test('SOC-001 E2EE messaging enforces confidentiality, AAD binding, expiry, deduplication, and wrong-recipient rejection', async () => {
  const [alice, bob, carol] = await Promise.all([createIdentity(), createIdentity(), createIdentity()]);
  const [bobEnc, carolEnc] = await Promise.all([createEncryptionKeypair(), createEncryptionKeypair()]);

  const bobProfile = await signProfile(bob, {displayName: 'Bob', encSpki: bobEnc.encSpki, seq: 1});
  const now = Date.now();
  const sentAtUtc = new Date(now).toISOString();
  const secretText = 'Meet at Relay-7 at 14:00 UTC!';

  const env = await encryptMessage({
    senderIdentity: alice,
    recipientProfile: bobProfile,
    plaintext: secretText,
    sentAtUtc,
    ttlMs: 10000
  });

  // Plaintext MUST NOT appear in wire JSON
  assert.equal(JSON.stringify(env).includes(secretText), false);

  // Bob decrypts once cleanly
  const dedup = new Set();
  const res = await decryptMessage({
    envelope: env,
    recipientIdentity: bob,
    recipientEncPrivateKey: bobEnc.privateKey,
    dedupSet: dedup,
    now: now + 1000
  });
  assert.equal(res.plaintext, secretText);
  assert.equal(res.senderPeerId, alice.peerId);

  // Duplicate delivery MUST fail closed
  await assert.rejects(
    () =>
      decryptMessage({
        envelope: env,
        recipientIdentity: bob,
        recipientEncPrivateKey: bobEnc.privateKey,
        dedupSet: dedup,
        now: now + 1000
      }),
    /duplicate-message/
  );

  // Wrong recipient Carol MUST fail closed
  await assert.rejects(
    () =>
      decryptMessage({
        envelope: env,
        recipientIdentity: carol,
        recipientEncPrivateKey: carolEnc.privateKey,
        dedupSet: new Set(),
        now: now + 1000
      }),
    /wrong-recipient/
  );

  // Expired envelope MUST fail closed
  await assert.rejects(
    () =>
      decryptMessage({
        envelope: env,
        recipientIdentity: bob,
        recipientEncPrivateKey: bobEnc.privateKey,
        dedupSet: new Set(),
        now: now + 20000
      }),
    /message-expired/
  );

  // Tampered ciphertext MUST fail signature check before decryption
  const tampered = structuredClone(env);
  const chars = tampered.ciphertext.split('');
  chars[0] = chars[0] === 'A' ? 'B' : 'A';
  tampered.ciphertext = chars.join('');
  await assert.rejects(
    () =>
      decryptMessage({
        envelope: tampered,
        recipientIdentity: bob,
        recipientEncPrivateKey: bobEnc.privateKey,
        dedupSet: new Set(),
        now: now + 1000
      }),
    /Invalid message signature|Non-canonical/
  );
});

test('SOC-002 blocklist, per-sender rate limiter, and signed abuse reports', async () => {
  const [alice, bob] = await Promise.all([createIdentity(), createIdentity()]);
  const bobEnc = await createEncryptionKeypair();
  const bobProfile = await signProfile(bob, {displayName: 'Bob', encSpki: bobEnc.encSpki, seq: 1});

  const blocklist = new Blocklist();
  assert.throws(() => blocklist.block(bob.peerId, 'self', {selfPeerId: bob.peerId}), /Cannot block self/);
  blocklist.block(alice.peerId, 'spam');

  const env = await encryptMessage({
    senderIdentity: alice,
    recipientProfile: bobProfile,
    plaintext: 'unwanted ping'
  });

  await assert.rejects(
    () =>
      decryptMessage({
        envelope: env,
        recipientIdentity: bob,
        recipientEncPrivateKey: bobEnc.privateKey,
        dedupSet: new Set(),
        blocklist
      }),
    /sender-blocked/
  );

  const limiter = new SenderRateLimiter({maxMessages: 2, windowMs: 5000});
  assert.equal(limiter.allow(alice.peerId, 1000).allowed, true);
  assert.equal(limiter.allow(alice.peerId, 2000).allowed, true);
  assert.equal(limiter.allow(alice.peerId, 3000).allowed, false);
  assert.equal(limiter.allow(alice.peerId, 6500).allowed, true);

  const report = await signAbuseReport(bob, {
    accusedPeerId: alice.peerId,
    reason: 'spam',
    evidenceDigest: randomNonce().replace(/./g, 'a').slice(0, 43) // verify 43-char/64-char check below
  }).catch(() => null);
  assert.equal(report, null); // invalid 43-char digest rejected or let's pass real digest

  const validReport = await signAbuseReport(bob, {
    accusedPeerId: alice.peerId,
    reason: 'spam',
    evidenceDigest: 'a'.repeat(64)
  });
  const okReport = await verifyAbuseReport(validReport);
  assert.equal(okReport.body.accusedPeerId, alice.peerId);
  await assert.rejects(
    () =>
      signAbuseReport(bob, {
        accusedPeerId: bob.peerId,
        reason: 'spam',
        evidenceDigest: 'a'.repeat(64)
      }),
    /self-targeted/
  );
});

test('STO-001 MemorySocialStore enforces consent, byte quotas, and per-item/peer/full deletion', async () => {
  const store = new MemorySocialStore({quotaBytes: 1200, consent: true});
  const alice = await createIdentity();
  const enc = await createEncryptionKeypair();
  const profile = await signProfile(alice, {displayName: 'Alice', encSpki: enc.encSpki, seq: 1});
  store.saveOwnProfile(profile);

  store.setConsent(false);
  assert.throws(
    () => store.saveMessage({msgId: 'm1', senderPeerId: alice.peerId, recipientPeerId: 'b', plaintext: 'hi'}),
    /storage-consent-required/
  );

  store.setConsent(true);
  store.saveMessage({msgId: 'm1', senderPeerId: alice.peerId, recipientPeerId: 'b', plaintext: 'hi'});
  assert.throws(
    () => store.saveMessage({msgId: 'm2', senderPeerId: alice.peerId, recipientPeerId: 'b', plaintext: 'x'.repeat(900)}),
    /storage-quota-exceeded/
  );
  assert.equal(store.listMessages().length, 1);

  assert.equal(store.deleteMessage('m1'), true);
  assert.equal(store.listMessages().length, 0);

  store.saveMessage({msgId: 'm3', senderPeerId: 'peerX', recipientPeerId: alice.peerId, plaintext: 'hello'});
  store.deletePeerData('peerX');
  assert.equal(store.listMessages().length, 0);

  store.wipeAll();
  assert.equal(store.getOwnProfile(), null);
});

test('STO-002 + SOC-001 3-peer authenticated PeerLab + Multi-Paxos offline encrypted mailbox delivery and ACK', async (t) => {
  const [alice, bob, carol] = await Promise.all([createIdentity(), createIdentity(), createIdentity()]);
  const [aliceEnc, bobEnc, carolEnc] = await Promise.all([
    createEncryptionKeypair(),
    createEncryptionKeypair(),
    createEncryptionKeypair()
  ]);
  const ids = [alice, bob, carol];
  const members = ids.map((i) => i.peerId);

  const peers = ids.map((id) =>
    createAuthenticatedMultiPaxos({
      clusterId: 'p2-social-mailbox-test',
      localPeerId: id.peerId,
      members,
      roundTimeoutMs: 120,
      maxRetries: 4
    })
  );

  const links = [];
  for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) {
    const pair = await connectPair(t, ids[i], ids[j]);
    peers[i].bridge.attach(pair.peerA.protocol);
    peers[j].bridge.attach(pair.peerB.protocol);
    links.push({i, j, ...pair});
  }

  const mailboxes = peers.map(({node}) => new PaxosSocialMailbox({node}));
  await peers[0].node.electLeader();

  const aliceProfile = await signProfile(alice, {displayName: 'Alice', encSpki: aliceEnc.encSpki, seq: 1});
  const bobProfile = await signProfile(bob, {displayName: 'Bob', encSpki: bobEnc.encSpki, seq: 1});
  await mailboxes[0].publishProfile(aliceProfile);
  await mailboxes[0].publishProfile(bobProfile);
  await new Promise((r) => setTimeout(r, 30));

  // Bob goes offline cleanly (detaches and closes PeerLab links)
  for (const l of links) {
    if (l.i === 1 || l.j === 1) {
      l.peerA.close();
      l.peerB.close();
    }
  }
  peers[1].bridge.detachAll();
  await new Promise((r) => setTimeout(r, 20));

  // Surviving 2/3 quorum (Alice + Carol) accepts E2EE message for offline Bob
  const now = Date.now();
  const secret = 'Offline Paxos-replicated secret for Bob!';
  const envelope = await encryptMessage({
    senderIdentity: alice,
    recipientProfile: mailboxes[0].getProfile(bob.peerId),
    plaintext: secret,
    sentAtUtc: new Date(now).toISOString(),
    ttlMs: 60000
  });
  const postRes = await mailboxes[0].postEncryptedMessage(envelope);
  assert.equal(postRes.applied, true);
  assert.equal(postRes.reason, 'posted');

  // Duplicate post MUST fail closed
  const dupRes = await mailboxes[0].postEncryptedMessage(envelope);
  assert.equal(dupRes.applied, false);
  assert.equal(dupRes.reason, 'duplicate-message');

  await new Promise((r) => setTimeout(r, 30));
  // Carol cannot see plaintext nor decrypt Bob's envelope
  assert.equal(JSON.stringify(mailboxes[2].snapshot({now})).includes(secret), false);
  await assert.rejects(
    () =>
      decryptMessage({
        envelope: mailboxes[2].fetchInbox(bob.peerId, {now})[0],
        recipientIdentity: carol,
        recipientEncPrivateKey: carolEnc.privateKey,
        now
      }),
    /wrong-recipient/
  );

  // Bob comes back online, reconnects to Alice & Carol, and catches up via SYNC_REQUEST
  for (const otherIdx of [0, 2]) {
    const pair = await connectPair(t, ids[otherIdx], ids[1]);
    peers[otherIdx].bridge.attach(pair.peerA.protocol);
    peers[1].bridge.attach(pair.peerB.protocol);
  }
  peers[1].node.requestSync(0);
  await new Promise((r) => setTimeout(r, 40));

  const bobInbox = mailboxes[1].fetchInbox(bob.peerId, {now});
  assert.equal(bobInbox.length, 1);

  const dec = await decryptMessage({
    envelope: bobInbox[0],
    recipientIdentity: bob,
    recipientEncPrivateKey: bobEnc.privateKey,
    dedupSet: new Set(),
    now: now + 500
  });
  assert.equal(dec.plaintext, secret);

  const ackRes = await mailboxes[0].ackMessage({
    recipientPeerId: bob.peerId,
    msgId: dec.msgId
  });
  assert.equal(ackRes.applied, true);

  await mailboxes[0].submitAbuseReport(
    await signAbuseReport(carol, {
      accusedPeerId: alice.peerId,
      reason: 'spam',
      evidenceDigest: 'b'.repeat(64)
    })
  );

  await new Promise((r) => setTimeout(r, 40));
  assert.equal(mailboxes[1].fetchInbox(bob.peerId, {now}).length, 0);
  assert.deepEqual(mailboxes[0].snapshot({now}), mailboxes[2].snapshot({now}));
  assert.deepEqual(mailboxes[0].snapshot({now}), mailboxes[1].snapshot({now}));
});
