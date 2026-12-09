import {createIdentity} from '../../src/identity/identity.mjs';
import {PeerLab} from '../../src/transport/session.mjs';
import {MultiPaxosNode} from '../../src/consensus/paxos.mjs';
import {AuthenticatedShardMux} from '../p3-r12/leased-shard.mjs';
import {QuarantineLeaseCoordinator} from './quarantine.mjs';
import {runAuditableWorkerShard, runHostWithSpotCheck, SPOT_CHECK_POS, TOKENS} from './experiment.mjs';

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

function waitForQuarantineAndLease(quarantinedWorkerId, jobId, shardId, ownerId, leaseEpoch, timeoutMs = 45000) {
  return waitForCondition(() => {
    const q = coordinator.getQuarantine(quarantinedWorkerId);
    const lease = coordinator.getLease(jobId, shardId);
    if (q && lease && lease.status === 'active' && lease.owner === ownerId && lease.epoch === leaseEpoch) {
      return {quarantine: q, lease};
    }
    return null;
  }, timeoutMs, `quarantine(${quarantinedWorkerId})+lease(${shardId}, epoch=${leaseEpoch})`);
}

window.__p3r13 = {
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

    coordinator = new QuarantineLeaseCoordinator({node: paxosNode});
    setStatus(`Cluster ready: ${clusterId} (${members.length} peers)`);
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
    setStatus(`Attached ${mux.stats().attachedPeers ?? ''} peers`);
    return true;
  },

  async runHostScenario({
    jobId,
    primaryPeerId,
    verifierPeerId,
    shardId = 'layer-1',
    auditShardId = 'layer-1:audit',
    tokens = TOKENS,
    spotCheckPos = SPOT_CHECK_POS,
    modelHash = 'a'.repeat(64),
    timeoutMs = 90000
  }) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new Error(`Host scenario timeout after ${timeoutMs}ms`)), timeoutMs);
    try {
      setStatus(`Running host scenario ${jobId}...`);
      await paxosNode.electLeader();
      const acqPrimary = await coordinator.acquireLease({
        jobId,
        shardId,
        workerId: primaryPeerId,
        leaseEpoch: 1,
        modelHash,
        ttlMs: 45000,
        issuedAt: Date.now()
      });
      if (!acqPrimary.applied) {
        throw new Error(`Failed acquiring primary lease: ${acqPrimary.reason}`);
      }
      const acqAudit = await coordinator.acquireLease({
        jobId,
        shardId: auditShardId,
        workerId: verifierPeerId,
        leaseEpoch: 1,
        modelHash,
        ttlMs: 45000,
        issuedAt: Date.now() + 1
      });
      if (!acqAudit.applied) {
        throw new Error(`Failed acquiring audit lease: ${acqAudit.reason}`);
      }

      const result = await runHostWithSpotCheck({
        coordinator,
        mux,
        waitActivation,
        hostPeerId: identity.peerId,
        primaryPeerId,
        verifierPeerId,
        jobId,
        shardId,
        auditShardId,
        tokens,
        spotCheckPos,
        modelHash,
        consent: true,
        signal: ac.signal
      });
      setStatus(`Host completed ${jobId} (epoch=${result.epochUsed})`);
      return {
        ...result,
        snapshot: coordinator.snapshot(),
        paxosStats: paxosNode.stats(),
        muxStats: mux.stats()
      };
    } finally {
      clearTimeout(timer);
    }
  },

  async runPrimaryWorker({
    jobId,
    hostPeerId,
    shardId = 'layer-1',
    expectedCount,
    poisonPos = null,
    poisonIndex = 0,
    poisonDelta = 0.25,
    timeoutMs = 90000
  }) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new Error(`Primary worker timeout after ${timeoutMs}ms`)), timeoutMs);
    try {
      setStatus(`Primary worker waiting lease for ${jobId}...`);
      await waitForLease(jobId, shardId, identity.peerId, 1, 45000);
      setStatus(`Primary worker running ${jobId} (poisonPos=${poisonPos})...`);
      const result = await runAuditableWorkerShard({
        coordinator,
        mux,
        waitActivation,
        localPeerId: identity.peerId,
        hostPeerId,
        jobId,
        shardId,
        leaseEpoch: 1,
        expectedCount,
        poisonPos,
        poisonIndex,
        poisonDelta,
        consent: true,
        signal: ac.signal
      });
      setStatus(`Primary worker finished ${jobId}`);
      return {
        ...result,
        snapshot: coordinator.snapshot(),
        paxosStats: paxosNode.stats(),
        muxStats: mux.stats()
      };
    } finally {
      clearTimeout(timer);
    }
  },

  async runVerifierWorker({
    jobId,
    hostPeerId,
    primaryPeerId,
    auditShardId = 'layer-1:audit',
    shardId = 'layer-1',
    auditExpectedCount = 2,
    failoverExpectedCount = null,
    timeoutMs = 90000
  }) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new Error(`Verifier worker timeout after ${timeoutMs}ms`)), timeoutMs);
    try {
      setStatus(`Verifier waiting audit lease for ${jobId}...`);
      await waitForLease(jobId, auditShardId, identity.peerId, 1, 45000);
      setStatus(`Verifier running audit prefix for ${jobId}...`);
      const auditResult = await runAuditableWorkerShard({
        coordinator,
        mux,
        waitActivation,
        localPeerId: identity.peerId,
        hostPeerId,
        jobId,
        shardId: auditShardId,
        leaseEpoch: 1,
        expectedCount: auditExpectedCount,
        consent: true,
        signal: ac.signal
      });

      let failoverResult = null;
      if (failoverExpectedCount !== null) {
        setStatus(`Verifier waiting quarantine + failover lease for ${jobId}...`);
        await waitForQuarantineAndLease(primaryPeerId, jobId, shardId, identity.peerId, 2, 45000);
        setStatus(`Verifier running epoch-2 failover for ${jobId}...`);
        failoverResult = await runAuditableWorkerShard({
          coordinator,
          mux,
          waitActivation,
          localPeerId: identity.peerId,
          hostPeerId,
          jobId,
          shardId,
          leaseEpoch: 2,
          expectedCount: failoverExpectedCount,
          consent: true,
          signal: ac.signal
        });
      }

      setStatus(`Verifier finished ${jobId}`);
      return {
        auditResult,
        failoverResult,
        snapshot: coordinator.snapshot(),
        paxosStats: paxosNode.stats(),
        muxStats: mux.stats()
      };
    } finally {
      clearTimeout(timer);
    }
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
