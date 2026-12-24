import {createIdentity} from '/src/identity/identity.mjs';
import {PeerLab} from '/src/transport/session.mjs';
import {createIndexedDBAcceptorStore, createMemoryAcceptorStore} from '/src/consensus/storage.mjs';
import {createAuthenticatedMultiPaxos} from '/src/consensus/peerlab-bridge.mjs';
import {PaxosReleaseGovernor} from '/src/distribution/paxos-releases.mjs';

const statusEl = document.getElementById('status');
const setStatus = (msg) => {
  if (statusEl) statusEl.textContent = msg;
};

let identity = null;
let memStore = null;
let idbStore = null;
let persistQueue = Promise.resolve();
let paxosNode = null;
let bridge = null;
let governor = null;
const peerLabs = new Map();

async function waitForCondition(predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = predicate();
    if (val) return val;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timeout waiting for ${label} after ${timeoutMs}ms`);
}

function closePeer(remotePeerId) {
  const pl = peerLabs.get(remotePeerId);
  if (pl) {
    try { pl.close('shutdown'); } catch {}
    peerLabs.delete(remotePeerId);
  }
  try { bridge?.detach(remotePeerId); } catch {}
}

window.__opsLab = {
  async initIdentity() {
    identity = await createIdentity();
    setStatus(`Identity ready: ${identity.peerId.slice(0, 12)}`);
    return {peerId: identity.peerId};
  },

  async setupCluster({clusterId, members, scope, networkId, signer}) {
    if (!identity) throw new Error('Call initIdentity() first');
    for (const remoteId of [...peerLabs.keys()]) {
      closePeer(remoteId);
    }
    bridge?.detachAll();
    idbStore?.close();

    memStore = createMemoryAcceptorStore();
    idbStore = await createIndexedDBAcceptorStore({dbName: 'synapse-ops-paxos-v1', scope});
    await idbStore.loadInto(memStore);
    persistQueue = Promise.resolve();

    const wired = createAuthenticatedMultiPaxos({
      clusterId,
      localPeerId: identity.peerId,
      members,
      store: memStore,
      consent: true,
      roundTimeoutMs: 300,
      maxRetries: 4,
      onPersist: (st) => {
        const snap = st.snapshot();
        persistQueue = persistQueue.then(async () => {
          const tmp = createMemoryAcceptorStore();
          tmp.restore(snap);
          await idbStore.persistFrom(tmp);
        });
      }
    });
    paxosNode = wired.node;
    bridge = wired.bridge;
    governor = new PaxosReleaseGovernor({node: paxosNode, networkId, signer});
    setStatus(`Governor ${scope} ready`);
    return {peerId: identity.peerId, scope};
  },

  async createOffer(remotePeerId) {
    const pl = new PeerLab(identity, remotePeerId, {
      iceServers: [],
      onStatus: () => {
        if (pl.closed) {
          try { bridge?.detach(remotePeerId); } catch {}
        }
      }
    });
    peerLabs.set(remotePeerId, pl);
    return pl.offer();
  },

  async acceptOffer(remotePeerId, offer) {
    const pl = new PeerLab(identity, remotePeerId, {
      iceServers: [],
      onStatus: () => {
        if (pl.closed) {
          try { bridge?.detach(remotePeerId); } catch {}
        }
      }
    });
    peerLabs.set(remotePeerId, pl);
    return pl.answer(offer);
  },

  async acceptAnswer(remotePeerId, answer) {
    const pl = peerLabs.get(remotePeerId);
    if (!pl) throw new Error(`Missing PeerLab for ${remotePeerId}`);
    await pl.accept(answer);
    return true;
  },

  async waitReadyAndAttach(remotePeerId, timeoutMs = 15000) {
    const pl = peerLabs.get(remotePeerId);
    if (!pl) throw new Error(`Missing PeerLab for ${remotePeerId}`);
    await waitForCondition(() => pl.state === 'ready', timeoutMs, `PeerLab ready (${remotePeerId})`);
    bridge.attach(pl.protocol);
    return true;
  },

  async electLeader() {
    await paxosNode.electLeader();
    return true;
  },

  async publishRelease(params) {
    const res = await governor.publishRelease(params);
    await persistQueue;
    return res;
  },

  async freezeIncident(params) {
    const res = await governor.freezeIncident(params);
    await persistQueue;
    return res;
  },

  async rollbackRelease(params) {
    const res = await governor.rollbackRelease(params);
    await persistQueue;
    return res;
  },

  async resolveIncident(params) {
    const res = await governor.resolveIncident(params);
    await persistQueue;
    return res;
  },

  async verifyActiveBundle(wire) {
    try {
      const res = await governor.verifyActiveBundle(wire);
      return {
        verified: true,
        sequence: res.sequence,
        protocol: res.protocol,
        manifestId: res.manifestId,
        fileCount: res.files.size
      };
    } catch (err) {
      return {verified: false, error: err.message};
    }
  },

  checkProtocolCompatibility(peerProtocol) {
    return governor.checkProtocolCompatibility(peerProtocol);
  },

  async snapshot() {
    await persistQueue;
    return {
      governor: governor ? governor.snapshot() : null,
      paxosStats: paxosNode ? paxosNode.stats() : null
    };
  },

  close() {
    for (const remoteId of [...peerLabs.keys()]) {
      closePeer(remoteId);
    }
    bridge?.detachAll();
    idbStore?.close();
    setStatus('Closed');
    return true;
  }
};
