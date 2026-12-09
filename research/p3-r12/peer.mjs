import {createIdentity} from '/src/identity/identity.mjs';
import {PeerLab} from '/src/transport/session.mjs';
import {MultiPaxosNode} from '/src/consensus/paxos.mjs';
import {ComputeLeaseCoordinator} from '/src/consensus/lease-coordinator.mjs';
import {createMemoryAcceptorStore} from '/src/consensus/storage.mjs';
import {
  AuthenticatedShardMux,
  decodeLeasedActivation
} from './leased-shard.mjs';
import {runLeasedHostWithFailover, runLeasedWorkerShard} from './experiment.mjs';

const statusEl = document.getElementById('status');

let identity = null;
let mux = null;
let node = null;
let coordinator = null;
const peerLabs = new Map();
const readyPromises = new Map();
const activationQueue = [];
const activationWaiters = [];

function checkActivationWaiters() {
  for (let i = activationWaiters.length - 1; i >= 0; i--) {
    const w = activationWaiters[i];
    const matchIdx = activationQueue.findIndex(
      (item) =>
        item.decoded.jobId === w.expectedJobId &&
        item.decoded.shardId === w.expectedShardId &&
        item.decoded.leaseEpoch === w.expectedEpoch &&
        item.decoded.from === w.expectedFrom &&
        item.decoded.stage === w.expectedStage &&
        item.decoded.pos === w.expectedPos
    );
    if (matchIdx !== -1) {
      const [found] = activationQueue.splice(matchIdx, 1);
      activationWaiters.splice(i, 1);
      w.cleanup();
      w.resolve(found.decoded);
    }
  }
}

function waitActivation({
  expectedJobId,
  expectedShardId,
  expectedEpoch,
  expectedFrom,
  expectedStage,
  expectedPos,
  timeoutMs = 5000,
  signal
}) {
  const idx = activationQueue.findIndex(
    (item) =>
      item.decoded.jobId === expectedJobId &&
      item.decoded.shardId === expectedShardId &&
      item.decoded.leaseEpoch === expectedEpoch &&
      item.decoded.from === expectedFrom &&
      item.decoded.stage === expectedStage &&
      item.decoded.pos === expectedPos
  );
  if (idx !== -1) {
    return Promise.resolve(activationQueue.splice(idx, 1)[0].decoded);
  }
  if (!mux.isAttached(expectedFrom)) {
    return Promise.reject(new Error('worker-disconnected'));
  }

  return new Promise((resolve, reject) => {
    let timer;
    let unsubDisconnect = () => {};
    const onAbort = () => {
      cleanup();
      reject(new Error('aborted'));
    };
    const cleanup = () => {
      clearTimeout(timer);
      unsubDisconnect();
      signal?.removeEventListener('abort', onAbort);
      const wi = activationWaiters.findIndex((x) => x.resolve === resolve);
      if (wi !== -1) activationWaiters.splice(wi, 1);
    };
    timer = setTimeout(() => {
      cleanup();
      reject(new Error('activation-timeout'));
    }, timeoutMs);
    unsubDisconnect = mux.onPeerDisconnect(expectedFrom, () => {
      cleanup();
      reject(new Error('worker-disconnected'));
    });
    signal?.addEventListener('abort', onAbort, {once: true});
    activationWaiters.push({
      expectedJobId,
      expectedShardId,
      expectedEpoch,
      expectedFrom,
      expectedStage,
      expectedPos,
      resolve,
      cleanup
    });
  });
}

function disconnectAll() {
  for (const pl of peerLabs.values()) {
    try { pl.close('simulated-crash'); } catch {}
  }
  peerLabs.clear();
  readyPromises.clear();
  mux?.detachAll();
  if (statusEl) statusEl.textContent = `${identity?.peerId?.slice(0, 8) ?? 'peer'}: disconnected`;
}

function attachPeerLab(remotePeerId) {
  let resolveReady, rejectReady;
  const readyPromise = new Promise((res, rej) => {
    resolveReady = res;
    rejectReady = rej;
  });
  const pl = new PeerLab(identity, remotePeerId, {
    iceServers: [],
    onStatus: (st) => {
      if (st === 'ready') {
        try {
          mux.attach(pl.protocol);
          resolveReady('ready');
        } catch (err) {
          rejectReady(err);
        }
      } else if (pl.closed) {
        mux?.detach(remotePeerId);
        rejectReady(new Error(st));
      }
    }
  });
  peerLabs.set(remotePeerId, pl);
  readyPromises.set(remotePeerId, readyPromise);
  return pl;
}

async function waitForLease({jobId, shardId, workerId, leaseEpoch, timeoutMs = 45000}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const l = coordinator.getLease(jobId, shardId);
    if (l && l.status === 'active' && l.owner === workerId && l.epoch === leaseEpoch) {
      return l;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for lease epoch ${leaseEpoch}`);
}

window.p3R12 = {
  async createIdentity() {
    identity = await createIdentity();
    return identity.peerId;
  },

  initCluster({clusterId, members, roundTimeoutMs = 300, maxRetries = 4}) {
    disconnectAll();
    activationQueue.length = 0;
    let nodeRef = null;
    mux = new AuthenticatedShardMux({
      clusterId,
      localPeerId: identity.peerId,
      members,
      consent: true,
      onPaxosFrame: (wire) => nodeRef?.receive(wire),
      onActivationFrame: (decoded) => {
        if (activationQueue.length >= 16) activationQueue.shift();
        activationQueue.push({decoded});
        checkActivationWaiters();
      }
    });
    node = new MultiPaxosNode({
      clusterId,
      nodeId: identity.peerId,
      members,
      store: createMemoryAcceptorStore(),
      consent: true,
      roundTimeoutMs,
      maxRetries,
      send: (target, wire) => mux.send(target, wire)
    });
    nodeRef = node;
    coordinator = new ComputeLeaseCoordinator({node});
    if (statusEl) statusEl.textContent = `${identity.peerId.slice(0, 8)}: initialized`;
    return identity.peerId;
  },

  async offer(remotePeerId) {
    return await attachPeerLab(remotePeerId).offer();
  },
  async answer(remotePeerId, offerWire) {
    return await attachPeerLab(remotePeerId).answer(offerWire);
  },
  async accept(remotePeerId, answerWire) {
    const pl = peerLabs.get(remotePeerId);
    await pl.accept(answerWire);
    await readyPromises.get(remotePeerId);
    return 'ready';
  },
  async waitReady(remotePeerId) {
    return await readyPromises.get(remotePeerId);
  },

  async electLeader() {
    return await node.electLeader();
  },

  async runWorkerUnauthorizedCheck({hostPeerId, jobId, shardId, leaseEpoch}) {
    const ctrl = new AbortController();
    try {
      await runLeasedWorkerShard({
        consent: true,
        signal: ctrl.signal,
        mux,
        coordinator,
        waitActivation,
        hostPeerId,
        localPeerId: identity.peerId,
        jobId,
        shardId,
        leaseEpoch
      });
      return {status: 'unexpected-pass'};
    } catch (err) {
      return {status: 'rejected', error: String(err.message)};
    }
  },

  async runWorker({hostPeerId, jobId, shardId, leaseEpoch, crashBeforeToken = null}) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 75000);
    try {
      await waitForLease({jobId, shardId, workerId: identity.peerId, leaseEpoch});
      return await runLeasedWorkerShard({
        consent: true,
        signal: ctrl.signal,
        mux,
        coordinator,
        waitActivation,
        hostPeerId,
        localPeerId: identity.peerId,
        jobId,
        shardId,
        leaseEpoch,
        crashBeforeToken,
        onSimulatedCrash: () => disconnectAll()
      });
    } finally {
      clearTimeout(timer);
    }
  },

  async runHostFailover({jobId, shardId, primaryWorkerId, backupWorkerId, modelHash}) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 75000);
    try {
      return await runLeasedHostWithFailover({
        consent: true,
        signal: ctrl.signal,
        mux,
        coordinator,
        waitActivation,
        localPeerId: identity.peerId,
        jobId,
        shardId,
        primaryWorkerId,
        backupWorkerId,
        modelHash
      });
    } finally {
      clearTimeout(timer);
    }
  },

  state() {
    return {
      peerId: identity?.peerId ?? null,
      muxStats: mux?.stats() ?? null,
      nodeStats: node?.stats() ?? null,
      leases: coordinator?.snapshot() ?? null
    };
  },

  disconnectAll
};

addEventListener('pagehide', disconnectAll);
