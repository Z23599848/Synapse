import {createIdentity} from '/src/identity/identity.mjs';
import {PeerLab} from '/src/transport/session.mjs';
import {createIndexedDBAcceptorStore, createMemoryAcceptorStore} from '/src/consensus/storage.mjs';
import {createAuthenticatedMultiPaxos} from '/src/consensus/peerlab-bridge.mjs';
import {ComputeLeaseCoordinator} from '/src/consensus/lease-coordinator.mjs';
import {encodePaxosFrame, PAXOS_PROTOCOL_VERSION} from '/src/consensus/wire.mjs';

const statusEl = document.getElementById('status');

let identity = null;
let memStore = null;
let idbStore = null;
let persistQueue = Promise.resolve();
let node = null;
let bridge = null;
let coordinator = null;
let clusterCfg = null;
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

window.paxosPeerLab = {
  async createIdentity() {
    identity = await createIdentity();
    return identity.peerId;
  },

  async initCluster({clusterId, members, scope, roundTimeoutMs = 300, maxRetries = 4}) {
    disconnectAll();
    idbStore?.close();
    clusterCfg = {clusterId, members};
    memStore = createMemoryAcceptorStore();
    idbStore = await createIndexedDBAcceptorStore({dbName: 'synapse-paxos-lab-v1', scope});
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
    coordinator = new ComputeLeaseCoordinator({node});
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

  async acquireLease(params) {
    return await coordinator.acquireLease(params);
  },

  async revokeLease(params) {
    return await coordinator.revokeLease(params);
  },

  async completeLease(params) {
    return await coordinator.completeLease(params);
  },

  async flushPersist() {
    await persistQueue;
    return {
      leaderPromise: memStore.getLeaderPromise(),
      acceptedCount: memStore.acceptedEntriesFrom(0).length
    };
  },

  // After full page reload, re-open IndexedDB cold by scope and verify durable Paxos safety invariants.
  async inspectPersistedAfterReload({clusterId, nodeId, members, scope}) {
    const reloadedMem = createMemoryAcceptorStore();
    const reloadedIdb = await createIndexedDBAcceptorStore({dbName: 'synapse-paxos-lab-v1', scope});
    try {
      await reloadedIdb.loadInto(reloadedMem);
      const leaderPromise = reloadedMem.getLeaderPromise();
      const acceptedEntries = reloadedMem.acceptedEntriesFrom(0);
      const sent = [];
      const {MultiPaxosNode} = await import('/src/consensus/paxos.mjs');
      const coldNode = new MultiPaxosNode({
        clusterId,
        nodeId,
        members,
        store: reloadedMem,
        consent: true,
        send: (_t, w) => sent.push(JSON.parse(w))
      });
      // Send a strictly lower ballot PREPARE (round 1 from a lexicographically smaller or equal id);
      // persisted leaderPromise (round >= 2 after failover) MUST reject with NACK!
      const staleRes = coldNode.receive(
        encodePaxosFrame({
          v: PAXOS_PROTOCOL_VERSION,
          type: 'PREPARE',
          clusterId,
          from: members[0],
          slot: 0,
          ballot: {round: 1, proposerId: members[0]},
          multi: true
        })
      );
      return {
        leaderPromise,
        acceptedCount: acceptedEntries.length,
        acceptedSlots: acceptedEntries.map((e) => e.slot),
        stalePreparePromised: staleRes.promised,
        nackEmitted: sent.some((m) => m.type === 'NACK' && m.highestBallot?.round >= 2)
      };
    } finally {
      reloadedIdb.close();
    }
  },

  disconnectAll,

  state() {
    return {
      peerId: identity?.peerId ?? null,
      nodeStats: node?.stats() ?? null,
      bridgeStats: bridge?.stats() ?? null,
      leases: coordinator?.snapshot() ?? null
    };
  }
};

addEventListener('pagehide', () => {
  disconnectAll();
  idbStore?.close();
});
