import test from 'node:test';
import assert from 'node:assert/strict';
import {createIdentity, digest} from '../src/identity/identity.mjs';
import {PeerLab} from '../src/transport/session.mjs';
import {createAuthenticatedMultiPaxos} from '../src/consensus/peerlab-bridge.mjs';
import {createRelease} from '../src/distribution/release.mjs';
import {
  applyReleaseGovernanceLog,
  PaxosReleaseGovernor,
  validateIncidentFreeze,
  validateReleasePublish
} from '../src/distribution/paxos-releases.mjs';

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

test('OPS-001 release validators and reducer enforce monotonic sequence, freeze blocking, and fail-closed rollback', async () => {
  const netId = await digest(new TextEncoder().encode('synapse-test-net'));
  const auth = await createIdentity();
  const manifest1 = await digest(new TextEncoder().encode('m1'));
  const manifest2 = await digest(new TextEncoder().encode('m2'));

  assert.throws(
    () =>
      validateReleasePublish({
        op: 'RELEASE_PUBLISH',
        networkId: netId,
        signer: auth.peerId,
        protocol: 1,
        minCompatibleProtocol: 2,
        sequence: 1,
        manifestId: manifest1,
        publishedAt: 100,
        notes: 'bad compat'
      }),
    /minCompatibleProtocol/
  );

  assert.throws(
    () =>
      validateIncidentFreeze({
        op: 'RELEASE_INCIDENT_FREEZE',
        incidentId: 'inc-1',
        severity: 'low',
        revokedSequence: 1,
        reason: 'bad sev',
        frozenAt: 100
      }),
    /Invalid incident severity/
  );

  const entries = [
    {
      slot: 0,
      isNoOp: false,
      value: {
        op: 'RELEASE_PUBLISH',
        networkId: netId,
        signer: auth.peerId,
        protocol: 1,
        minCompatibleProtocol: 1,
        sequence: 1,
        manifestId: manifest1,
        publishedAt: 100,
        notes: 'v1'
      }
    },
    {
      slot: 1,
      isNoOp: false,
      value: {
        op: 'RELEASE_PUBLISH',
        networkId: netId,
        signer: auth.peerId,
        protocol: 2,
        minCompatibleProtocol: 1,
        sequence: 2,
        manifestId: manifest2,
        publishedAt: 200,
        notes: 'v2 buggy'
      }
    },
    {
      slot: 2,
      isNoOp: false,
      value: {
        op: 'RELEASE_INCIDENT_FREEZE',
        incidentId: 'INC-2026-01',
        severity: 'critical',
        revokedSequence: 2,
        reason: 'memory-leak-regression',
        frozenAt: 300
      }
    },
    {
      slot: 3,
      isNoOp: false,
      value: {
        op: 'RELEASE_PUBLISH',
        networkId: netId,
        signer: auth.peerId,
        protocol: 2,
        minCompatibleProtocol: 1,
        sequence: 3,
        manifestId: manifest1,
        publishedAt: 350,
        notes: 'blocked during freeze'
      }
    }
  ];

  const state = applyReleaseGovernanceLog(entries, {networkId: netId, signer: auth.peerId});
  assert.equal(state.outcomes.get(0).applied, true);
  assert.equal(state.outcomes.get(1).applied, true);
  assert.equal(state.outcomes.get(2).applied, true);
  assert.equal(state.frozen, true);
  assert.equal(state.activeSequence, 1);
  assert.equal(state.rollbackActive, true);
  assert.deepEqual(state.revokedSequences, [2]);
  assert.equal(state.outcomes.get(3).applied, false);
  assert.equal(state.outcomes.get(3).reason, 'release-frozen-incident');
});

test('GOV-001 + OPS-001 operator shutdown survival, incident freeze/rollback, and patch verification across 3-peer PeerLab Multi-Paxos', async (t) => {
  const [releaseAuthority, operatorPeer, peerB, peerC] = await Promise.all([
    createIdentity(),
    createIdentity(),
    createIdentity(),
    createIdentity()
  ]);
  const networkId = await digest(new TextEncoder().encode('synapse-ops-drill-network'));

  const v1 = await createRelease(releaseAuthority, {
    networkId,
    protocol: 1,
    sequence: 1,
    files: new Map([['app.mjs', 'export const version = 1;\n']])
  });
  const v2 = await createRelease(releaseAuthority, {
    networkId,
    protocol: 2,
    sequence: 2,
    files: new Map([['app.mjs', 'export const version = 2; // regression\n']])
  });
  const v3 = await createRelease(releaseAuthority, {
    networkId,
    protocol: 2,
    sequence: 3,
    files: new Map([['app.mjs', 'export const version = 3; // patched\n']])
  });

  const ids = [operatorPeer, peerB, peerC];
  const members = ids.map((i) => i.peerId);
  const peers = ids.map((id) =>
    createAuthenticatedMultiPaxos({
      clusterId: 'p5-ops-drill-cluster',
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

  const govs = peers.map(({node}) => new PaxosReleaseGovernor({node, networkId, signer: releaseAuthority.peerId}));

  // 1. Operator leads and publishes v1 (seq 1)
  await peers[0].node.electLeader();
  const pub1 = await govs[0].publishRelease({
    protocol: 1,
    minCompatibleProtocol: 1,
    sequence: 1,
    manifestId: v1.manifestId,
    notes: 'initial-v1'
  });
  assert.equal(pub1.applied, true);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal((await govs[1].verifyActiveBundle(v1.wire)).sequence, 1);

  // 2. GOV-001 Operator shutdown: operator closes all transport links and leaves cluster permanently
  for (const l of links) {
    if (l.i === 0 || l.j === 0) {
      l.peerA.close();
      l.peerB.close();
    }
  }
  peers[0].bridge.detachAll();
  await new Promise((r) => setTimeout(r, 20));

  // 3. Community quorum {peerB, peerC} elects peerB as new Multi-Paxos leader and publishes v2 (seq 2)
  await peers[1].node.electLeader();
  const pub2 = await govs[1].publishRelease({
    protocol: 2,
    minCompatibleProtocol: 1,
    sequence: 2,
    manifestId: v2.manifestId,
    notes: 'v2-candidate'
  });
  assert.equal(pub2.applied, true);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal((await govs[2].verifyActiveBundle(v2.wire)).sequence, 2);

  // 4. Incident freeze revoking v2 + explicit rollback to v1
  const frz = await govs[1].freezeIncident({
    incidentId: 'INC-2026-09',
    severity: 'critical',
    revokedSequence: 2,
    reason: 'critical-regression-in-v2'
  });
  assert.equal(frz.applied, true);
  assert.equal(frz.reason, 'incident-frozen');

  const blockedPub = await govs[1].publishRelease({
    protocol: 2,
    minCompatibleProtocol: 2,
    sequence: 3,
    manifestId: v3.manifestId,
    notes: 'should-fail-while-frozen'
  });
  assert.equal(blockedPub.applied, false);
  assert.equal(blockedPub.reason, 'release-frozen-incident');

  const rb = await govs[1].rollbackRelease({
    incidentId: 'INC-2026-09',
    targetSequence: 1,
    targetManifestId: v1.manifestId,
    reason: 'restore-known-good-v1'
  });
  assert.equal(rb.applied, true);
  assert.equal(rb.activeSequence, 1);

  await new Promise((r) => setTimeout(r, 30));
  assert.equal((await govs[2].verifyActiveBundle(v1.wire)).sequence, 1);
  await assert.rejects(() => govs[2].verifyActiveBundle(v2.wire), /Unexpected release manifest|Incompatible protocol/);

  // 5. Incident resolved -> patched v3 (seq 3, minCompatibleProtocol 2) published
  const rslv = await govs[1].resolveIncident({incidentId: 'INC-2026-09', resolution: 'patched-in-v3'});
  assert.equal(rslv.applied, true);

  const pub3 = await govs[1].publishRelease({
    protocol: 2,
    minCompatibleProtocol: 2,
    sequence: 3,
    manifestId: v3.manifestId,
    notes: 'patched-v3'
  });
  assert.equal(pub3.applied, true);

  await new Promise((r) => setTimeout(r, 30));
  assert.equal(govs[2].checkProtocolCompatibility(1).compatible, false);
  assert.equal(govs[2].checkProtocolCompatibility(2).compatible, true);
  assert.equal((await govs[2].verifyActiveBundle(v3.wire)).sequence, 3);
  await assert.rejects(() => govs[2].verifyActiveBundle(v1.wire), /Release rollback|Incompatible protocol/);
  assert.deepEqual(govs[1].snapshot(), govs[2].snapshot());
});
