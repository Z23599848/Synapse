import test from 'node:test';
import assert from 'node:assert/strict';
import {createIdentity, digest, randomNonce} from '../src/identity/identity.mjs';
import {PeerLab} from '../src/transport/session.mjs';
import {createAuthenticatedMultiPaxos} from '../src/consensus/peerlab-bridge.mjs';
import {
  applyIdentityRecoveryLog,
  PaxosIdentityCoordinator,
  signDeviceRevocation,
  signGuardianPolicy,
  signRecoveryAttestation,
  verifyDeviceRevocation,
  verifyGuardianPolicy,
  verifyRecoveryAttestation
} from '../src/identity/paxos-recovery.mjs';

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

test('ID-002 signed guardian policies, recovery attestations, and device revocations reject tampering and invalid bounds', async () => {
  const [root, g1, g2, g3, newRoot, device] = await Promise.all([
    createIdentity(),
    createIdentity(),
    createIdentity(),
    createIdentity(),
    createIdentity(),
    createIdentity()
  ]);

  const policy = await signGuardianPolicy(root, {guardians: [g1.peerId, g2.peerId, g3.peerId], threshold: 2, seq: 1});
  const vp = await verifyGuardianPolicy(policy);
  assert.equal(vp.body.threshold, 2);

  const badPolicy = structuredClone(policy);
  badPolicy.body.threshold = 3;
  await assert.rejects(() => verifyGuardianPolicy(badPolicy), /Invalid guardian policy signature/);

  await assert.rejects(
    () => signGuardianPolicy(root, {guardians: [root.peerId, g1.peerId], threshold: 2}),
    /Root cannot be its own guardian/
  );

  const att = await signRecoveryAttestation(g1, {
    oldRootPeerId: root.peerId,
    newRootPeerId: newRoot.peerId,
    newRootSpki: newRoot.spki,
    recoveryNonce: randomNonce()
  });
  const va = await verifyRecoveryAttestation(att);
  assert.equal(va.body.guardianPeerId, g1.peerId);

  const rev = await signDeviceRevocation(root, {devicePeerId: device.peerId, reason: 'laptop-stolen', seq: 1});
  const vr = await verifyDeviceRevocation(rev);
  assert.equal(vr.body.devicePeerId, device.peerId);
});

test('ID-002 reducer enforces M-of-N recovery, name migration, root revocation, and deterministic collisions', async () => {
  const netId = await digest(new TextEncoder().encode('synapse-id-recovery-net'));
  const [oldRoot, newRoot, g1, g2, outsider, otherUser, device] = await Promise.all([
    createIdentity(),
    createIdentity(),
    createIdentity(),
    createIdentity(),
    createIdentity(),
    createIdentity(),
    createIdentity()
  ]);

  const policy = await signGuardianPolicy(oldRoot, {guardians: [g1.peerId, g2.peerId], threshold: 2, seq: 1});
  const nonce = randomNonce();
  const att1 = await signRecoveryAttestation(g1, {
    oldRootPeerId: oldRoot.peerId,
    newRootPeerId: newRoot.peerId,
    newRootSpki: newRoot.spki,
    recoveryNonce: nonce
  });
  const badAtt = await signRecoveryAttestation(outsider, {
    oldRootPeerId: oldRoot.peerId,
    newRootPeerId: newRoot.peerId,
    newRootSpki: newRoot.spki,
    recoveryNonce: nonce
  });
  const att2 = await signRecoveryAttestation(g2, {
    oldRootPeerId: oldRoot.peerId,
    newRootPeerId: newRoot.peerId,
    newRootSpki: newRoot.spki,
    recoveryNonce: nonce
  });
  const rev = await signDeviceRevocation(oldRoot, {devicePeerId: device.peerId, reason: 'compromised', seq: 1});

  const entries = [
    {slot: 0, isNoOp: false, value: {op: 'GUARDIAN_POLICY_SET', policy}},
    {slot: 1, isNoOp: false, value: {op: 'NAME_CLAIM', networkId: netId, name: 'alice', rootPeerId: oldRoot.peerId, seq: 1, claimedAt: 100}},
    {slot: 2, isNoOp: false, value: {op: 'NAME_CLAIM', networkId: netId, name: 'alice', rootPeerId: otherUser.peerId, seq: 1, claimedAt: 110}},
    {slot: 3, isNoOp: false, value: {op: 'DEVICE_REVOKE', revocation: rev}},
    {slot: 4, isNoOp: false, value: {op: 'RECOVERY_ATTEST', attestation: badAtt}},
    {slot: 5, isNoOp: false, value: {op: 'RECOVERY_ATTEST', attestation: att1}},
    {slot: 6, isNoOp: false, value: {op: 'RECOVERY_ATTEST', attestation: att2}},
    {slot: 7, isNoOp: false, value: {op: 'NAME_CLAIM', networkId: netId, name: 'bob', rootPeerId: oldRoot.peerId, seq: 1, claimedAt: 200}}
  ];

  const st = applyIdentityRecoveryLog(entries, {networkId: netId});
  assert.equal(st.outcomes.get(0).applied, true);
  assert.equal(st.outcomes.get(1).reason, 'name-claimed');
  assert.equal(st.outcomes.get(2).applied, false);
  assert.equal(st.outcomes.get(2).reason, 'name-collision');
  assert.equal(st.outcomes.get(2).disambiguatedHandle, `alice#${otherUser.peerId.slice(0, 6)}`);
  assert.equal(st.outcomes.get(3).reason, 'device-revoked');
  assert.equal(st.outcomes.get(4).applied, false);
  assert.equal(st.outcomes.get(4).reason, 'unauthorized-guardian');
  assert.equal(st.outcomes.get(5).reason, 'attestation-recorded');
  assert.equal(st.outcomes.get(6).reason, 'recovery-completed');
  assert.deepEqual(st.outcomes.get(6).migratedNames, ['alice']);
  assert.equal(st.names.get('alice').owner, newRoot.peerId);
  assert.equal(st.outcomes.get(7).applied, false);
  assert.equal(st.outcomes.get(7).reason, 'root-revoked');
});

test('ID-002 3-peer authenticated PeerLab Multi-Paxos replicates guardian recovery, device revocation, and name collisions', async (t) => {
  const netId = await digest(new TextEncoder().encode('synapse-p1-id002-mesh'));
  const [g0, g1, g2, aliceOld, aliceNew, lostDevice, rival] = await Promise.all([
    createIdentity(),
    createIdentity(),
    createIdentity(),
    createIdentity(),
    createIdentity(),
    createIdentity(),
    createIdentity()
  ]);

  const ids = [g0, g1, g2];
  const members = ids.map((i) => i.peerId);
  const peers = ids.map((id) =>
    createAuthenticatedMultiPaxos({
      clusterId: 'p1-id002-test',
      localPeerId: id.peerId,
      members,
      roundTimeoutMs: 120,
      maxRetries: 4
    })
  );

  for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) {
    const {peerA, peerB} = await connectPair(t, ids[i], ids[j]);
    peers[i].bridge.attach(peerA.protocol);
    peers[j].bridge.attach(peerB.protocol);
  }

  const coords = peers.map(({node}) => new PaxosIdentityCoordinator({node, networkId: netId}));
  await peers[0].node.electLeader();

  const policy = await signGuardianPolicy(aliceOld, {guardians: members, threshold: 2, seq: 1});
  assert.equal((await coords[0].setGuardianPolicy(policy)).applied, true);
  assert.equal((await coords[0].claimName({name: 'alice', rootPeerId: aliceOld.peerId, seq: 1})).applied, true);

  const collision = await coords[0].claimName({name: 'alice', rootPeerId: rival.peerId, seq: 1});
  assert.equal(collision.applied, false);
  assert.equal(collision.reason, 'name-collision');

  const rev = await signDeviceRevocation(aliceOld, {devicePeerId: lostDevice.peerId, reason: 'device-lost', seq: 1});
  assert.equal((await coords[0].revokeDevice(rev)).applied, true);

  const rNonce = randomNonce();
  const a0 = await signRecoveryAttestation(g0, {
    oldRootPeerId: aliceOld.peerId,
    newRootPeerId: aliceNew.peerId,
    newRootSpki: aliceNew.spki,
    recoveryNonce: rNonce
  });
  const a1 = await signRecoveryAttestation(g1, {
    oldRootPeerId: aliceOld.peerId,
    newRootPeerId: aliceNew.peerId,
    newRootSpki: aliceNew.spki,
    recoveryNonce: rNonce
  });

  assert.equal((await coords[0].submitRecoveryAttestation(a0)).reason, 'attestation-recorded');
  assert.equal((await coords[0].submitRecoveryAttestation(a1)).reason, 'recovery-completed');

  const blockedOld = await coords[0].claimName({name: 'alice-second', rootPeerId: aliceOld.peerId, seq: 1});
  assert.equal(blockedOld.applied, false);
  assert.equal(blockedOld.reason, 'root-revoked');

  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(coords[0].snapshot(), coords[1].snapshot());
  assert.deepEqual(coords[0].snapshot(), coords[2].snapshot());
  assert.equal(coords[2].resolveRoot(aliceOld.peerId).currentRoot, aliceNew.peerId);
  assert.equal(coords[2].resolveRoot(aliceOld.peerId).revoked, true);
  assert.equal(coords[2].isDeviceRevoked(aliceOld.peerId, lostDevice.peerId), true);
  const resolved = coords[2].resolveName('alice');
  assert.equal(resolved.status, 'claimed-with-collisions');
  assert.equal(resolved.owner, aliceNew.peerId);
  assert.equal(resolved.collisions.length, 1);
});
