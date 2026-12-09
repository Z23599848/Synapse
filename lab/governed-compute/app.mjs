import {createIdentity} from '/src/identity/identity.mjs';
import {PeerLab} from '/src/transport/session.mjs';
import {createMemoryAcceptorStore} from '/src/consensus/storage.mjs';
import {createAuthenticatedMultiPaxos} from '/src/consensus/peerlab-bridge.mjs';
import {ComputeLeaseCoordinator} from '/src/consensus/lease-coordinator.mjs';
import {ConsentGovernor, DISCLOSURE_ITEMS, DISCLOSURE_VERSION} from '/src/compute/governor.mjs';
import {JobGuard} from '/src/compute/job-guard.mjs';
import {GovernedWorker} from '/src/compute/governed-worker.mjs';
import {REFERENCE_KERNELS, REFERENCE_KERNEL_LIMITS} from '/src/compute/reference-kernels.mjs';

const statusEl = document.getElementById('status');

let identity = null;
let node = null;
let bridge = null;
let leases = null;
let governor = null;
let guard = null;
let worker = null;
const peerLabs = new Map();
const readyPromises = new Map();

function disconnectAll() {
  for (const pl of peerLabs.values()) {
    try { pl.close('manual-disconnect'); } catch {}
  }
  peerLabs.clear();
  readyPromises.clear();
  bridge?.detachAll();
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
          bridge.attach(pl.protocol);
          resolveReady('ready');
        } catch (err) {
          rejectReady(err);
        }
      } else if (pl.closed) {
        bridge?.detach(remotePeerId);
        rejectReady(new Error(st));
      }
    }
  });
  peerLabs.set(remotePeerId, pl);
  readyPromises.set(remotePeerId, readyPromise);
  return pl;
}

// The governor consumes the page's real visibility signal (document.visibilityState / visibilitychange).
// Foreground-only workers are preempted when the tab is hidden.
document.addEventListener('visibilitychange', () => {
  governor?.setVisibility(document.visibilityState === 'visible' ? 'visible' : 'hidden');
});

window.govLab = {
  async createIdentity() {
    identity = await createIdentity();
    return identity.peerId;
  },

  async initCluster({clusterId, members, roundTimeoutMs = 300, maxRetries = 4, models, rate}) {
    disconnectAll();
    const wired = createAuthenticatedMultiPaxos({
      clusterId,
      localPeerId: identity.peerId,
      members,
      store: createMemoryAcceptorStore(),
      consent: true,
      roundTimeoutMs,
      maxRetries
    });
    node = wired.node;
    bridge = wired.bridge;
    leases = new ComputeLeaseCoordinator({node});
    governor = new ConsentGovernor({visibility: document.visibilityState === 'visible' ? 'visible' : 'hidden'});
    guard = new JobGuard({kernels: REFERENCE_KERNEL_LIMITS, models, limits: rate ? {rate} : {}});
    worker = new GovernedWorker({workerId: identity.peerId, governor, guard, leases, kernels: REFERENCE_KERNELS});
    if (statusEl) statusEl.textContent = `${identity.peerId.slice(0, 8)}: ready`;
    return {peerId: identity.peerId};
  },

  async offer(remotePeerId) {
    return await attachPeerLab(remotePeerId).offer();
  },

  async answer(remotePeerId, offerWire) {
    return await attachPeerLab(remotePeerId).answer(offerWire);
  },

  async accept(remotePeerId, answerWire) {
    const pl = peerLabs.get(remotePeerId);
    if (!pl) throw new Error('Missing PeerLab for ' + remotePeerId);
    await pl.accept(answerWire);
    await readyPromises.get(remotePeerId);
    return 'ready';
  },

  async waitReady(remotePeerId) {
    const p = readyPromises.get(remotePeerId);
    if (!p) throw new Error('Missing ready promise for ' + remotePeerId);
    return await p;
  },

  async electLeader() {
    return await node.electLeader();
  },

  optIn({budgets, foregroundOnly = true}) {
    return governor.optIn({acknowledgement: {version: DISCLOSURE_VERSION, accepted: [...DISCLOSURE_ITEMS]}, budgets, foregroundOnly});
  },

  optInWithoutAcknowledgement({budgets}) {
    try {
      governor.optIn({acknowledgement: {version: DISCLOSURE_VERSION, accepted: []}, budgets});
      return {threw: false};
    } catch (err) {
      return {threw: true, message: String(err.message)};
    }
  },

  pause() {
    return governor.pause();
  },

  resume() {
    return governor.resume();
  },

  revoke() {
    return governor.revoke();
  },

  async handleFrame(peerId, frame) {
    return await worker.handleFrame(peerId, frame);
  },

  visibility() {
    return {documentState: document.visibilityState, governor: governor.visibility};
  },

  state() {
    return {
      peerId: identity?.peerId ?? null,
      committedCount: node ? node.committedLog({includeNoOp: true}).length : 0,
      leases: leases?.snapshot() ?? null,
      governor: governor?.report() ?? null,
      guard: guard ? {stats: guard.stats, reserved: guard.ledger.totalReserved, reservations: guard.ledger.count} : null,
      bridgeStats: bridge?.stats() ?? null
    };
  },

  disconnectAll
};

addEventListener('pagehide', () => {
  governor?.revoke();
  disconnectAll();
});
