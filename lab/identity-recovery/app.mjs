import {createIdentity} from '/src/identity/identity.mjs';
import {PeerLab} from '/src/transport/session.mjs';
import {createIndexedDBAcceptorStore, createMemoryAcceptorStore} from '/src/consensus/storage.mjs';
import {createAuthenticatedMultiPaxos} from '/src/consensus/peerlab-bridge.mjs';
import {PaxosIdentityCoordinator, signRecoveryAttestation} from '/src/identity/paxos-recovery.mjs';

const statusEl = document.getElementById('status');

let identity = null;
let memStore = null;
let idbStore = null;
let persistQueue = Promise.resolve();
let node = null;
let bridge = null;
let coordinator = null;
const peerLabs = new Map();
const readyPromises = new Map();

function disconnectAll() {
  for (const pl of peerLabs.values()) {
    try { pl.close('manual-disconnect'); } catch {}
  }
  peerLabs.clear();
  readyPromises.clear();
  bridge?.detachAll();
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

window.idRecoveryLab = {
  async createIdentity() {
    identity = await createIdentity();
    return identity.peerId;
  },

  async initCluster({clusterId, networkId, members, scope, roundTimeoutMs = 300, maxRetries = 4}) {
    disconnectAll();
    idbStore?.close();
    memStore = createMemoryAcceptorStore();
    idbStore = await createIndexedDBAcceptorStore({dbName: 'synapse-id002-lab-v1', scope});
    await idbStore.loadInto(memStore);
    persistQueue = Promise.resolve();

    const wired = createAuthenticatedMultiPaxos({
      clusterId,
      localPeerId: identity.peerId,
      members,
      store: memStore,
      consent: true,
      roundTimeoutMs,
      maxRetries,
      onPersist: (st) => {
        const snap = st.snapshot();
        persistQueue = persistQueue.then(async () => {
          const temp = createMemoryAcceptorStore();
          temp.restore(snap);
          await idbStore.persistFrom(temp);
        });
      }
    });
    node = wired.node;
    bridge = wired.bridge;
    coordinator = new PaxosIdentityCoordinator({node, networkId});
    if (statusEl) statusEl.textContent = `${identity.peerId.slice(0, 8)}: ready`;
    return {peerId: identity.peerId, loadedLeaderBallot: memStore.getLeaderPromise().ballot};
  },

  async offer(remotePeerId) {
    const pl = attachPeerLab(remotePeerId);
    return await pl.offer();
  },

  async answer(remotePeerId, offerWire) {
    const pl = attachPeerLab(remotePeerId);
    return await pl.answer(offerWire);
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

  async signAttestation({oldRootPeerId, newRootPeerId, newRootSpki, recoveryNonce}) {
    return await signRecoveryAttestation(identity, {
      oldRootPeerId,
      newRootPeerId,
      newRootSpki,
      recoveryNonce
    });
  },

  async setGuardianPolicy(policy) {
    return await coordinator.setGuardianPolicy(policy);
  },

  async submitRecoveryAttestation(att) {
    return await coordinator.submitRecoveryAttestation(att);
  },

  async revokeDevice(rev) {
    return await coordinator.revokeDevice(rev);
  },

  async claimName(params) {
    return await coordinator.claimName(params);
  },

  async releaseName(params) {
    return await coordinator.releaseName(params);
  },

  resolveRoot(peerId) {
    return coordinator.resolveRoot(peerId);
  },

  resolveName(name) {
    return coordinator.resolveName(name);
  },

  isDeviceRevoked(rootPeerId, devicePeerId) {
    return coordinator.isDeviceRevoked(rootPeerId, devicePeerId);
  },

  async flushPersist() {
    await persistQueue;
    return {
      leaderPromise: memStore.getLeaderPromise(),
      acceptedCount: memStore.acceptedEntriesFrom(0).length
    };
  },

  async inspectPersistedAfterReload({scope}) {
    const reloadedMem = createMemoryAcceptorStore();
    const reloadedIdb = await createIndexedDBAcceptorStore({dbName: 'synapse-id002-lab-v1', scope});
    try {
      await reloadedIdb.loadInto(reloadedMem);
      const leaderPromise = reloadedMem.getLeaderPromise();
      const acceptedEntries = reloadedMem.acceptedEntriesFrom(0);
      return {
        leaderPromise,
        acceptedCount: acceptedEntries.length,
        acceptedSlots: acceptedEntries.map((e) => e.slot)
      };
    } finally {
      reloadedIdb.close();
    }
  },

  disconnectAll,

  state() {
    return {
      peerId: identity?.peerId ?? null,
      committedCount: node ? node.committedLog({includeNoOp: true}).length : 0,
      nodeStats: node?.stats() ?? null,
      bridgeStats: bridge?.stats() ?? null,
      snapshot: coordinator?.snapshot() ?? null
    };
  }
};

addEventListener('pagehide', () => {
  disconnectAll();
  idbStore?.close();
});
