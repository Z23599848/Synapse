import test from 'node:test';
import assert from 'node:assert/strict';
import {createIdentity} from '../../src/identity/identity.mjs';
import {PeerLab} from '../../src/transport/session.mjs';
import {createAuthenticatedMultiPaxos} from '../../src/consensus/peerlab-bridge.mjs';
import {
  AdaptiveLeaseCoordinator,
  applyAdaptiveClusterLog,
  assertAuthorizedAdaptiveLease,
  CAPABILITY_OP,
  PAUSE_OP,
  validateCapabilityCommand,
  validatePauseCommand
} from './capabilities.mjs';
import {selectPlacement, summarizeBenchmark} from './scheduler.mjs';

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

test('validateCapabilityCommand and validatePauseCommand reject missing consent and invalid bounds', () => {
  assert.throws(
    () =>
      validateCapabilityCommand({
        op: CAPABILITY_OP,
        workerId: 'worker-b',
        consent: false,
        foregroundState: 'idle',
        maxGpuBytes: 524288,
        maxSeq: 8,
        measuredTokenMs: 12.5,
        rttMs: 1.2,
        adapterVendor: 'google',
        adapterArchitecture: 'swiftshader',
        isFallbackAdapter: false,
        epoch: 1,
        advertisedAt: 100
      }),
    /explicit worker consent/
  );

  assert.throws(
    () =>
      validateCapabilityCommand({
        op: CAPABILITY_OP,
        workerId: 'worker-b',
        consent: true,
        foregroundState: 'unknown',
        maxGpuBytes: 524288,
        maxSeq: 8,
        measuredTokenMs: 12.5,
        rttMs: 1.2,
        adapterVendor: 'google',
        adapterArchitecture: 'swiftshader',
        isFallbackAdapter: false,
        epoch: 1,
        advertisedAt: 100
      }),
    /foregroundState/
  );

  assert.throws(
    () =>
      validatePauseCommand({
        op: PAUSE_OP,
        workerId: 'worker-b',
        paused: true,
        reason: '',
        epoch: 1,
        updatedAt: 100
      }),
    /reason/
  );
});

test('applyAdaptiveClusterLog enforces pause revocation, foreground-busy gate, and stale epochs', () => {
  const baseCap = (workerId, foregroundState, epoch) => ({
    op: CAPABILITY_OP,
    workerId,
    consent: true,
    foregroundState,
    maxGpuBytes: 524288,
    maxSeq: 8,
    measuredTokenMs: 15,
    rttMs: 2,
    adapterVendor: 'google',
    adapterArchitecture: 'swiftshader',
    isFallbackAdapter: false,
    epoch,
    advertisedAt: 100
  });

  const modelHash = 'a'.repeat(64);
  const entries = [
    {slot: 0, isNoOp: false, value: baseCap('worker-b', 'foreground-busy', 2)},
    {slot: 1, isNoOp: false, value: baseCap('worker-b', 'idle', 1)}, // stale epoch
    {
      slot: 2,
      isNoOp: false,
      value: {
        op: 'LEASE_ACQUIRE',
        jobId: 'job-1',
        shardId: 'layer-1',
        workerId: 'worker-b',
        leaseEpoch: 1,
        modelHash,
        ttlMs: 5000,
        issuedAt: 120
      }
    },
    {slot: 3, isNoOp: false, value: baseCap('worker-c', 'idle', 1)},
    {
      slot: 4,
      isNoOp: false,
      value: {
        op: 'LEASE_ACQUIRE',
        jobId: 'job-1',
        shardId: 'layer-1',
        workerId: 'worker-c',
        leaseEpoch: 1,
        modelHash,
        ttlMs: 5000,
        issuedAt: 130
      }
    },
    {
      slot: 5,
      isNoOp: false,
      value: {
        op: PAUSE_OP,
        workerId: 'worker-c',
        paused: true,
        reason: 'user-paused',
        epoch: 1,
        updatedAt: 140
      }
    },
    {
      slot: 6,
      isNoOp: false,
      value: {
        op: 'LEASE_ACQUIRE',
        jobId: 'job-1',
        shardId: 'layer-1',
        workerId: 'worker-c',
        leaseEpoch: 2,
        modelHash,
        ttlMs: 5000,
        issuedAt: 150
      }
    }
  ];

  const {leases, outcomes, pausedWorkers} = applyAdaptiveClusterLog(entries);
  assert.equal(outcomes.get(0).applied, true);
  assert.equal(outcomes.get(1).applied, false);
  assert.equal(outcomes.get(1).reason, 'stale-capability-epoch');
  assert.equal(outcomes.get(2).applied, false);
  assert.equal(outcomes.get(2).reason, 'worker-foreground-busy');
  assert.equal(outcomes.get(4).applied, true);
  assert.equal(outcomes.get(5).applied, true);
  assert.equal(outcomes.get(5).reason, 'paused');
  assert.deepEqual(outcomes.get(5).revokedKeys, ['job-1::layer-1']);
  assert.equal(pausedWorkers.get('worker-c').paused, true);
  assert.equal(outcomes.get(6).applied, false);
  assert.equal(outcomes.get(6).reason, 'worker-paused');
  assert.equal(leases.get('job-1::layer-1').status, 'revoked');
});

test('selectPlacement enforces AI-003 overhead gate, exclusion reasons, and memory constraint overrides', () => {
  const jobSpec = {requiredFullGpuBytes: 262144, requiredWorkerGpuBytes: 131072, seqLen: 8};
  const workers = [
    {workerId: 'w-q', consent: true, foregroundState: 'idle', maxGpuBytes: 524288, maxSeq: 8, measuredTokenMs: 2, rttMs: 1},
    {workerId: 'w-p', consent: true, foregroundState: 'idle', maxGpuBytes: 524288, maxSeq: 8, measuredTokenMs: 2, rttMs: 1},
    {workerId: 'w-busy', consent: true, foregroundState: 'foreground-busy', maxGpuBytes: 524288, maxSeq: 8, measuredTokenMs: 3, rttMs: 1},
    {workerId: 'w-slow', consent: true, foregroundState: 'idle', maxGpuBytes: 524288, maxSeq: 8, measuredTokenMs: 40, rttMs: 5},
    {workerId: 'w-fast', consent: true, foregroundState: 'background', maxGpuBytes: 524288, maxSeq: 8, measuredTokenMs: 10, rttMs: 2}
  ];

  // Unconstrained host with local (8ms) faster than best sharded (4 + 10 + 4 = 18ms) -> local-only!
  const localWins = selectPlacement({
    hostCapability: {localFullTokenMs: 8, hostStageMs: 4, maxGpuBytes: 524288},
    workers,
    quarantinedIds: new Set(['w-q']),
    pausedIds: new Set(['w-p']),
    jobSpec
  });
  assert.equal(localWins.mode, 'local-only');
  assert.equal(localWins.reason, 'overhead-exceeds-gain');
  assert.equal(localWins.bestCandidateWorkerId, 'w-fast');
  assert.equal(localWins.excluded.length, 3);

  // Constrained host (maxGpuBytes < 262144) -> layer-sharded picks fastest eligible (w-fast)
  const memConstrained = selectPlacement({
    hostCapability: {localFullTokenMs: 8, hostStageMs: 4, maxGpuBytes: 131072},
    workers,
    quarantinedIds: new Set(['w-q']),
    pausedIds: new Set(['w-p']),
    jobSpec
  });
  assert.equal(memConstrained.mode, 'layer-sharded');
  assert.equal(memConstrained.reason, 'host-memory-constrained');
  assert.equal(memConstrained.primaryWorkerId, 'w-fast');
  assert.equal(memConstrained.verifierWorkerId, 'w-slow');

  // Unconstrained slow local host (local 35ms > sharded 18ms) -> layer-sharded due to latency gain!
  const shardedWins = selectPlacement({
    hostCapability: {localFullTokenMs: 35, hostStageMs: 4, maxGpuBytes: 524288},
    workers,
    quarantinedIds: new Set(['w-q']),
    pausedIds: new Set(['w-p']),
    jobSpec
  });
  assert.equal(shardedWins.mode, 'layer-sharded');
  assert.equal(shardedWins.reason, 'measured-latency-gain');
  assert.equal(shardedWins.primaryWorkerId, 'w-fast');

  const summary = summarizeBenchmark({
    localRun: {
      tokens: [1, 4, 2],
      totalMs: 60,
      warmTokenMs: 12,
      tokenLatenciesMs: [36, 12, 12],
      logitsComparison: {passed: true},
      resultHash: 'h'.repeat(64)
    },
    shardedRun: {
      tokens: [1, 4, 2],
      totalMs: 45,
      warmTokenMs: 8,
      tokenLatenciesMs: [29, 8, 8],
      networkBytesTransferred: 1200,
      logitsComparison: {passed: true},
      resultHash: 'h'.repeat(64)
    },
    placementDecision: shardedWins
  });
  assert.equal(summary.shardedFaster, true);
  assert.equal(summary.shardedWarmFaster, true);
  assert.equal(summary.resultHashMatch, true);
  assert.equal(summary.logitsPassedBoth, true);
  assert.equal(summary.networkBytesTransferred, 1200);
});

test('3-peer authenticated Multi-Paxos replicates capabilities, pause state, and placement agreement', async (t) => {
  const ids = await Promise.all([createIdentity(), createIdentity(), createIdentity()]);
  const members = ids.map((id) => id.peerId);
  const peers = ids.map((id) =>
    createAuthenticatedMultiPaxos({
      clusterId: 'p3-r14-adaptive-test',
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

  const coords = peers.map(({node}) => new AdaptiveLeaseCoordinator({node}));
  const modelHash = 'a'.repeat(64);
  await peers[0].node.electLeader();

  await coords[0].advertiseCapability({
    workerId: ids[1].peerId,
    consent: true,
    foregroundState: 'idle',
    maxGpuBytes: 524288,
    maxSeq: 8,
    measuredTokenMs: 11.2,
    rttMs: 1.5,
    adapterVendor: 'google',
    adapterArchitecture: 'swiftshader',
    isFallbackAdapter: false,
    epoch: 1
  });
  await coords[0].advertiseCapability({
    workerId: ids[2].peerId,
    consent: true,
    foregroundState: 'idle',
    maxGpuBytes: 524288,
    maxSeq: 8,
    measuredTokenMs: 24.5,
    rttMs: 1.8,
    adapterVendor: 'google',
    adapterArchitecture: 'swiftshader',
    isFallbackAdapter: false,
    epoch: 1
  });

  // Pause worker 1
  const pauseRes = await coords[0].setWorkerPaused({
    workerId: ids[1].peerId,
    paused: true,
    reason: 'battery-saver',
    epoch: 1
  });
  assert.equal(pauseRes.applied, true, JSON.stringify(pauseRes));

  // Acquiring paused worker 1 MUST fail closed
  const blocked = await coords[0].acquireLease({
    jobId: 'job-r14',
    shardId: 'layer-1',
    workerId: ids[1].peerId,
    leaseEpoch: 1,
    modelHash,
    ttlMs: 5000,
    issuedAt: 100
  });
  assert.equal(blocked.applied, false);
  assert.equal(blocked.reason, 'worker-paused');

  // Scheduler selects remaining unpaused worker 2
  const caps = coords[0].listCapabilities();
  const pausedSet = new Set(coords[0].snapshot().pausedWorkers.filter((p) => p.paused).map((p) => p.workerId));
  const decision = selectPlacement({
    hostCapability: {localFullTokenMs: 10, hostStageMs: 4, maxGpuBytes: 131072},
    workers: caps,
    pausedIds: pausedSet,
    jobSpec: {requiredFullGpuBytes: 262144, requiredWorkerGpuBytes: 131072, seqLen: 8}
  });
  assert.equal(decision.mode, 'layer-sharded');
  assert.equal(decision.primaryWorkerId, ids[2].peerId);

  const okAcq = await coords[0].acquireLease({
    jobId: 'job-r14',
    shardId: 'layer-1',
    workerId: decision.primaryWorkerId,
    leaseEpoch: 1,
    modelHash,
    ttlMs: 5000,
    issuedAt: 120
  });
  assert.equal(okAcq.applied, true);

  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(coords[0].snapshot(), coords[1].snapshot());
  assert.deepEqual(coords[0].snapshot(), coords[2].snapshot());
  assert.equal(
    assertAuthorizedAdaptiveLease(coords[2], {
      jobId: 'job-r14',
      shardId: 'layer-1',
      workerId: ids[2].peerId,
      leaseEpoch: 1
    }).authorized,
    true
  );
  assert.throws(
    () =>
      assertAuthorizedAdaptiveLease(coords[1], {
        jobId: 'job-r14',
        shardId: 'layer-1',
        workerId: ids[1].peerId,
        leaseEpoch: 1
      }),
    /worker-paused/
  );
});
