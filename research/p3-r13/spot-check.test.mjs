import test from 'node:test';
import assert from 'node:assert/strict';
import {createIdentity} from '../../src/identity/identity.mjs';
import {PeerLab} from '../../src/transport/session.mjs';
import {createAuthenticatedMultiPaxos} from '../../src/consensus/peerlab-bridge.mjs';
import {
  compareHiddenVectors,
  DEFAULT_ABS_TOL,
  DEFAULT_REL_TOL,
  hashHiddenVectorHex,
  sha256EvidenceHex
} from './spot-check.mjs';
import {
  applyQuarantinedLeaseLog,
  assertAuthorizedQuarantinedLease,
  QUARANTINE_OP,
  QuarantineLeaseCoordinator,
  validateQuarantineCommand
} from './quarantine.mjs';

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

test('compareHiddenVectors accepts GPU noise within tolerance and flags poisoned indices', () => {
  const ref = Float32Array.from([0.1, -0.25, 0.5, -1.2, 0.0, 2.0, -0.75, 0.33]);
  const honest = Float32Array.from([0.1 + 1e-6, -0.25 - 2e-6, 0.5 + 5e-7, -1.2, 1e-7, 2.0 + 1e-5, -0.75, 0.33]);
  const okRes = compareHiddenVectors(honest, ref);
  assert.equal(okRes.ok, true);
  assert.deepEqual(okRes.mismatchedIndices, []);
  assert.equal(okRes.absTol, DEFAULT_ABS_TOL);
  assert.equal(okRes.relTol, DEFAULT_REL_TOL);
  assert.ok(okRes.maxAbsDiff < 2e-5);

  const poisoned = Float32Array.from(ref);
  poisoned[0] += 0.25;
  poisoned[5] -= 0.01;
  const badRes = compareHiddenVectors(poisoned, ref);
  assert.equal(badRes.ok, false);
  assert.deepEqual(badRes.mismatchedIndices, [0, 5]);
  assert.ok(Math.abs(badRes.maxAbsDiff - 0.25) < 1e-6);

  const withNaN = Float32Array.from(ref);
  withNaN[3] = Number.NaN;
  const nanRes = compareHiddenVectors(withNaN, ref);
  assert.equal(nanRes.ok, false);
  assert.equal(nanRes.nonFinite, true);
  assert.deepEqual(nanRes.mismatchedIndices, [3]);

  assert.throws(() => compareHiddenVectors(ref, [1, 2, 3]), /Vector length mismatch/);
});

test('sha256EvidenceHex and hashHiddenVectorHex are canonical and deterministic', async () => {
  const v1 = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8];
  const hv1 = await hashHiddenVectorHex(v1);
  const hv2 = await hashHiddenVectorHex(Float32Array.from(v1));
  assert.match(hv1, /^[a-f0-9]{64}$/);
  assert.equal(hv1, hv2);

  const e1 = await sha256EvidenceHex({b: 2, a: 1, nested: {y: 9, x: 8}});
  const e2 = await sha256EvidenceHex({nested: {x: 8, y: 9}, a: 1, b: 2});
  assert.match(e1, /^[a-f0-9]{64}$/);
  assert.equal(e1, e2);
});

test('validateQuarantineCommand and applyQuarantinedLeaseLog enforce quarantine invariants', () => {
  assert.throws(
    () =>
      validateQuarantineCommand({
        op: QUARANTINE_OP,
        workerId: 'peer-b',
        verifierId: 'peer-b',
        jobId: 'job-1',
        shardId: 'layer-1',
        leaseEpoch: 1,
        pos: 1,
        evidenceHash: 'a'.repeat(64),
        reason: 'activation-divergence',
        maxAbsDiff: 0.25,
        issuedAt: 100
      }),
    /verifierId must differ/
  );

  const entries = [
    {
      slot: 0,
      isNoOp: false,
      value: {
        op: 'LEASE_ACQUIRE',
        jobId: 'job-1',
        shardId: 'layer-1',
        workerId: 'worker-b',
        leaseEpoch: 1,
        modelHash: 'a'.repeat(64),
        ttlMs: 5000,
        issuedAt: 100
      }
    },
    {
      slot: 1,
      isNoOp: false,
      value: {
        op: QUARANTINE_OP,
        workerId: 'worker-b',
        verifierId: 'worker-c',
        jobId: 'job-1',
        shardId: 'layer-1',
        leaseEpoch: 1,
        pos: 1,
        evidenceHash: 'b'.repeat(64),
        reason: 'activation-divergence',
        maxAbsDiff: 0.25,
        issuedAt: 120
      }
    },
    {
      slot: 2,
      isNoOp: false,
      value: {
        op: 'LEASE_ACQUIRE',
        jobId: 'job-1',
        shardId: 'layer-1',
        workerId: 'worker-b',
        leaseEpoch: 2,
        modelHash: 'a'.repeat(64),
        ttlMs: 5000,
        issuedAt: 140
      }
    },
    {
      slot: 3,
      isNoOp: false,
      value: {
        op: 'LEASE_ACQUIRE',
        jobId: 'job-1',
        shardId: 'layer-1',
        workerId: 'worker-c',
        leaseEpoch: 2,
        modelHash: 'a'.repeat(64),
        ttlMs: 5000,
        issuedAt: 150
      }
    }
  ];

  const {leases, quarantined, outcomes} = applyQuarantinedLeaseLog(entries);
  assert.equal(outcomes.get(0).applied, true);
  assert.equal(outcomes.get(1).applied, true);
  assert.equal(outcomes.get(1).reason, 'quarantined');
  assert.deepEqual(outcomes.get(1).revokedKeys, ['job-1::layer-1']);
  assert.equal(quarantined.has('worker-b'), true);

  assert.equal(outcomes.get(2).applied, false);
  assert.equal(outcomes.get(2).reason, 'worker-quarantined');

  assert.equal(outcomes.get(3).applied, true);
  assert.equal(outcomes.get(3).reason, 'reassigned');
  const active = leases.get('job-1::layer-1');
  assert.equal(active.owner, 'worker-c');
  assert.equal(active.epoch, 2);
  assert.equal(active.status, 'active');
});

test('3-peer authenticated Multi-Paxos replicates WORKER_QUARANTINE and blocks re-acquisition', async (t) => {
  const ids = await Promise.all([createIdentity(), createIdentity(), createIdentity()]);
  const members = ids.map((id) => id.peerId);
  const peers = ids.map((id) =>
    createAuthenticatedMultiPaxos({
      clusterId: 'p3-r13-quarantine-test',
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

  const coords = peers.map(({node}) => new QuarantineLeaseCoordinator({node}));
  const modelHash = 'a'.repeat(64);
  const evidenceHash = await sha256EvidenceHex({pos: 1, mismatchedIndices: [0]});

  const acq1 = await coords[0].acquireLease({
    jobId: 'job-r13',
    shardId: 'layer-1',
    workerId: ids[1].peerId,
    leaseEpoch: 1,
    modelHash,
    ttlMs: 5000,
    issuedAt: 100
  });
  assert.equal(acq1.applied, true);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(
    assertAuthorizedQuarantinedLease(coords[1], {
      jobId: 'job-r13',
      shardId: 'layer-1',
      workerId: ids[1].peerId,
      leaseEpoch: 1
    }).authorized,
    true
  );

  // Spot-check catches poisoned primary (ids[1]); host quarantines worker-b
  const quar = await coords[0].quarantineWorker({
    workerId: ids[1].peerId,
    verifierId: ids[2].peerId,
    jobId: 'job-r13',
    shardId: 'layer-1',
    leaseEpoch: 1,
    pos: 1,
    evidenceHash,
    reason: 'activation-divergence',
    maxAbsDiff: 0.25,
    issuedAt: 150
  });
  assert.equal(quar.applied, true);
  assert.equal(quar.reason, 'quarantined');

  // Re-acquisition for quarantined worker MUST fail closed
  const reAcq = await coords[0].acquireLease({
    jobId: 'job-r13',
    shardId: 'layer-1',
    workerId: ids[1].peerId,
    leaseEpoch: 2,
    modelHash,
    ttlMs: 5000,
    issuedAt: 200
  });
  assert.equal(reAcq.applied, false);
  assert.equal(reAcq.reason, 'worker-quarantined');

  // Honest verifier (ids[2]) acquires epoch 2
  const failover = await coords[0].acquireLease({
    jobId: 'job-r13',
    shardId: 'layer-1',
    workerId: ids[2].peerId,
    leaseEpoch: 2,
    modelHash,
    ttlMs: 5000,
    issuedAt: 220
  });
  assert.equal(failover.applied, true);
  assert.equal(failover.reason, 'reassigned');

  await new Promise((r) => setTimeout(r, 40));

  // All 3 peers agree bit-for-bit on both lease and quarantine tables
  assert.deepEqual(coords[0].snapshot(), coords[1].snapshot());
  assert.deepEqual(coords[0].snapshot(), coords[2].snapshot());
  assert.throws(
    () =>
      assertAuthorizedQuarantinedLease(coords[1], {
        jobId: 'job-r13',
        shardId: 'layer-1',
        workerId: ids[1].peerId,
        leaseEpoch: 1
      }),
    /worker-quarantined/
  );
  assert.equal(
    assertAuthorizedQuarantinedLease(coords[2], {
      jobId: 'job-r13',
      shardId: 'layer-1',
      workerId: ids[2].peerId,
      leaseEpoch: 2
    }).authorized,
    true
  );
});
