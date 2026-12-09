import {createIdentity} from '../../src/identity/identity.mjs';
import {PeerLab} from '../../src/transport/session.mjs';
import {MultiPaxosNode} from '../../src/consensus/paxos.mjs';
import {AuthenticatedShardMux, encodeLeasedActivation} from '../p3-r12/leased-shard.mjs';
import {AdaptiveLeaseCoordinator} from './capabilities.mjs';
import {selectPlacement, summarizeBenchmark} from './scheduler.mjs';
import {
  probeWorkerCapability,
  runLocalMonolithicBaseline,
  runScheduledHostShard,
  runScheduledWorkerShard,
  TOKENS
} from './experiment.mjs';

const statusEl = document.getElementById('status');
const setStatus = (msg) => {
  if (statusEl) statusEl.textContent = msg;
};

let identity = null;
let mux = null;
let paxosNode = null;
let coordinator = null;
const peerConnections = new Map();
const activationBuffer = new Map();
const activationWaiters = new Map();

function actKey({jobId, shardId, leaseEpoch, stage, pos, from}) {
  return `${jobId}::${shardId}::${leaseEpoch}::${stage}::${pos}::${from}`;
}

function enqueueActivation(frame, from) {
  // Handle PeerLab RTT echo probes directly so Host measures real authenticated DataChannel RTT.
  if (frame.jobId === 'rtt-probe' && frame.stage === 'hidden-in' && mux && identity) {
    const reply = encodeLeasedActivation({
      jobId: 'rtt-probe',
      shardId: frame.shardId,
      leaseEpoch: frame.leaseEpoch,
      from: identity.peerId,
      stage: 'hidden-out',
      pos: frame.pos,
      hidden: frame.hidden
    });
    mux.send(from, reply);
    return;
  }

  const entry = {...frame, from};
  const key = actKey(entry);
  const waiters = activationWaiters.get(key);
  if (waiters && waiters.length > 0) {
    const resolve = waiters.shift();
    if (waiters.length === 0) activationWaiters.delete(key);
    resolve(entry);
    return;
  }
  const buf = activationBuffer.get(key) ?? [];
  buf.push(entry);
  activationBuffer.set(key, buf);
}

function waitActivation({jobId, shardId, leaseEpoch, stage, pos, from, timeoutMs = 15000}) {
  const key = actKey({jobId, shardId, leaseEpoch, stage, pos, from});
  const buf = activationBuffer.get(key);
  if (buf && buf.length > 0) {
    const entry = buf.shift();
    if (buf.length === 0) activationBuffer.delete(key);
    return Promise.resolve(entry);
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const list = activationWaiters.get(key);
      if (list) {
        const idx = list.indexOf(onFrame);
        if (idx >= 0) list.splice(idx, 1);
        if (list.length === 0) activationWaiters.delete(key);
      }
      reject(new Error(`Timeout waiting for activation ${key} after ${timeoutMs}ms`));
    }, timeoutMs);

    function onFrame(entry) {
      clearTimeout(timer);
      resolve(entry);
    }

    const waiters = activationWaiters.get(key) ?? [];
    waiters.push(onFrame);
    activationWaiters.set(key, waiters);
  });
}

async function waitForCondition(predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = predicate();
    if (val) return val;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timeout waiting for ${label} after ${timeoutMs}ms`);
}

function waitForLease(jobId, shardId, workerId, leaseEpoch, timeoutMs = 45000) {
  return waitForCondition(() => {
    const lease = coordinator.getLease(jobId, shardId);
    if (lease && lease.status === 'active' && lease.owner === workerId && lease.epoch === leaseEpoch) {
      return lease;
    }
    return null;
  }, timeoutMs, `lease(${jobId}, ${shardId}, ${workerId}, epoch=${leaseEpoch})`);
}

window.__p3r14 = {
  async initIdentity() {
    identity = await createIdentity();
    setStatus(`Identity ready: ${identity.peerId}`);
    return {peerId: identity.peerId};
  },

  setupCluster({clusterId, members}) {
    if (!identity) throw new Error('Call initIdentity() first');
    activationBuffer.clear();
    activationWaiters.clear();

    mux = new AuthenticatedShardMux({
      clusterId,
      localPeerId: identity.peerId,
      members,
      consent: true,
      onPaxosFrame: (wire) => paxosNode?.receive(wire),
      onActivationFrame: (frame, from) => enqueueActivation(frame, from)
    });

    paxosNode = new MultiPaxosNode({
      clusterId,
      nodeId: identity.peerId,
      members,
      consent: true,
      roundTimeoutMs: 400,
      maxRetries: 6,
      send: (targetPeerId, wire) => mux.send(targetPeerId, wire)
    });

    coordinator = new AdaptiveLeaseCoordinator({node: paxosNode});
    setStatus(`Cluster ready: ${clusterId}`);
    return {peerId: identity.peerId, clusterId};
  },

  async createOffer(remotePeerId) {
    const peer = new PeerLab(identity, remotePeerId);
    peerConnections.set(remotePeerId, peer);
    return peer.offer();
  },

  async acceptOffer(remotePeerId, offer) {
    const peer = new PeerLab(identity, remotePeerId);
    peerConnections.set(remotePeerId, peer);
    return peer.answer(offer);
  },

  async acceptAnswer(remotePeerId, answer) {
    const peer = peerConnections.get(remotePeerId);
    if (!peer) throw new Error(`Missing PeerLab for ${remotePeerId}`);
    await peer.accept(answer);
    return true;
  },

  async waitReadyAndAttach(remotePeerId, timeoutMs = 15000) {
    const peer = peerConnections.get(remotePeerId);
    if (!peer) throw new Error(`Missing PeerLab for ${remotePeerId}`);
    await waitForCondition(() => peer.state === 'ready', timeoutMs, `PeerLab ready (${remotePeerId})`);
    mux.attach(peer.protocol);
    return true;
  },

  async electLeader() {
    await paxosNode.electLeader();
    return true;
  },

  async measurePeerRtt(targetPeerId, rounds = 3) {
    const samples = [];
    const zeros = Float32Array.from([0, 0, 0, 0, 0, 0, 0, 0]);
    for (let i = 0; i < rounds; i++) {
      const wire = encodeLeasedActivation({
        jobId: 'rtt-probe',
        shardId: 'probe',
        leaseEpoch: 1,
        from: identity.peerId,
        stage: 'hidden-in',
        pos: i,
        hidden: zeros
      });
      const t0 = performance.now();
      mux.send(targetPeerId, wire);
      await waitActivation({
        jobId: 'rtt-probe',
        shardId: 'probe',
        leaseEpoch: 1,
        stage: 'hidden-out',
        pos: i,
        from: targetPeerId,
        timeoutMs: 5000
      });
      samples.push(performance.now() - t0);
    }
    samples.sort((a, b) => a - b);
    return Number(samples[Math.floor(samples.length / 2)].toFixed(3));
  },

  async runLocalBaseline({tokens = TOKENS, timeoutMs = 45000} = {}) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new Error(`Local baseline timeout after ${timeoutMs}ms`)), timeoutMs);
    try {
      setStatus('Running local monolithic WebGPU baseline...');
      return await runLocalMonolithicBaseline({tokens, consent: true, signal: ac.signal});
    } finally {
      clearTimeout(timer);
    }
  },

  async probeWorker({foregroundState = 'idle', artificialLatencyMs = 0, rttMs = 1, timeoutMs = 45000} = {}) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new Error(`Probe timeout after ${timeoutMs}ms`)), timeoutMs);
    try {
      setStatus(`Probing WebGPU capability (${foregroundState})...`);
      return await probeWorkerCapability({
        localPeerId: identity.peerId,
        consent: true,
        signal: ac.signal,
        foregroundState,
        artificialLatencyMs,
        rttMs
      });
    } finally {
      clearTimeout(timer);
    }
  },

  async advertiseWorkerCapability(cap) {
    return coordinator.advertiseCapability(cap);
  },

  async setWorkerPaused({workerId, paused, reason, epoch}) {
    return coordinator.setWorkerPaused({workerId, paused, reason, epoch});
  },

  async runConstrainedPlacementAndLease({
    jobId,
    busyWorkerId,
    idleWorkerId,
    localRun,
    modelHash = 'a'.repeat(64)
  }) {
    const snap = coordinator.snapshot();
    const pausedSet = new Set(snap.pausedWorkers.filter((p) => p.paused).map((p) => p.workerId));
    const quarantinedSet = new Set(snap.quarantined.map((q) => q.workerId));
    const jobSpec = {requiredFullGpuBytes: 262144, requiredWorkerGpuBytes: 131072, seqLen: 8};

    const constrainedDecision = selectPlacement({
      hostCapability: {
        localFullTokenMs: localRun.warmTokenMs,
        hostStageMs: localRun.warmTokenMs * 0.5,
        maxGpuBytes: 131072
      },
      workers: snap.capabilities,
      quarantinedIds: quarantinedSet,
      pausedIds: pausedSet,
      jobSpec
    });

    const busyAcquireAttempt = await coordinator.acquireLease({
      jobId,
      shardId: 'layer-1',
      workerId: busyWorkerId,
      leaseEpoch: 1,
      modelHash,
      ttlMs: 45000,
      issuedAt: Date.now()
    });

    const leaseGrant = await coordinator.acquireLease({
      jobId,
      shardId: 'layer-1',
      workerId: constrainedDecision.primaryWorkerId,
      leaseEpoch: 1,
      modelHash,
      ttlMs: 45000,
      issuedAt: Date.now() + 1
    });

    return {
      constrainedDecision,
      busyAcquireAttempt,
      leaseGrant
    };
  },

  async runHostShardedJob({jobId, workerPeerId, tokens = TOKENS, leaseEpoch = 1, timeoutMs = 90000}) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new Error(`Host sharded job timeout after ${timeoutMs}ms`)), timeoutMs);
    try {
      setStatus(`Running sharded WebGPU job ${jobId}...`);
      return await runScheduledHostShard({
        coordinator,
        mux,
        waitActivation,
        hostPeerId: identity.peerId,
        workerPeerId,
        jobId,
        shardId: 'layer-1',
        leaseEpoch,
        tokens,
        consent: true,
        signal: ac.signal
      });
    } finally {
      clearTimeout(timer);
    }
  },

  async runScheduledWorker({jobId, hostPeerId, shardId = 'layer-1', leaseEpoch = 1, expectedCount = 3, timeoutMs = 90000}) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new Error(`Scheduled worker timeout after ${timeoutMs}ms`)), timeoutMs);
    try {
      setStatus(`Worker waiting lease for ${jobId}...`);
      await waitForLease(jobId, shardId, identity.peerId, leaseEpoch, 45000);
      setStatus(`Worker executing ${jobId}...`);
      return await runScheduledWorkerShard({
        coordinator,
        mux,
        waitActivation,
        localPeerId: identity.peerId,
        hostPeerId,
        jobId,
        shardId,
        leaseEpoch,
        expectedCount,
        consent: true,
        signal: ac.signal
      });
    } finally {
      clearTimeout(timer);
    }
  },

  async verifyPausedBlocksAcquireAndOverheadGate({localRun, shardedRun, pausedWorkerId, jobSpec}) {
    const pausedSnap = coordinator.snapshot();
    const pausedSet = new Set(pausedSnap.pausedWorkers.filter((p) => p.paused).map((p) => p.workerId));
    const quarantinedSet = new Set(pausedSnap.quarantined.map((q) => q.workerId));

    const pausedAcquireAttempt = await coordinator.acquireLease({
      jobId: 'job-r14-paused-check',
      shardId: 'layer-1',
      workerId: pausedWorkerId,
      leaseEpoch: 1,
      modelHash: 'a'.repeat(64),
      ttlMs: 45000,
      issuedAt: Date.now()
    });

    const noEligibleDecision = selectPlacement({
      hostCapability: {
        localFullTokenMs: localRun.warmTokenMs,
        hostStageMs: shardedRun.hostStageMs,
        maxGpuBytes: 131072
      },
      workers: pausedSnap.capabilities,
      quarantinedIds: quarantinedSet,
      pausedIds: pausedSet,
      jobSpec
    });

    await coordinator.setWorkerPaused({
      workerId: pausedWorkerId,
      paused: false,
      reason: 'user-resumed',
      epoch: 2
    });

    const resumedSnap = coordinator.snapshot();
    const resumedPausedSet = new Set(resumedSnap.pausedWorkers.filter((p) => p.paused).map((p) => p.workerId));

    const unconstrainedDecision = selectPlacement({
      hostCapability: {
        localFullTokenMs: localRun.warmTokenMs,
        hostStageMs: shardedRun.hostStageMs,
        maxGpuBytes: 524288
      },
      workers: resumedSnap.capabilities,
      quarantinedIds: quarantinedSet,
      pausedIds: resumedPausedSet,
      jobSpec
    });

    const benchmarkSummary = summarizeBenchmark({
      localRun,
      shardedRun,
      placementDecision: unconstrainedDecision
    });

    return {
      pausedAcquireAttempt,
      noEligibleDecision,
      unconstrainedDecision,
      benchmarkSummary,
      paxosStats: paxosNode.stats(),
      muxStats: mux.stats()
    };
  },

  snapshot() {
    return coordinator ? coordinator.snapshot() : null;
  },

  close() {
    try {
      mux?.detachAll();
    } catch {
      // ignore
    }
    for (const peer of peerConnections.values()) {
      try {
        peer.close();
      } catch {
        // ignore
      }
    }
    peerConnections.clear();
  }
};
