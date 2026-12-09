import {MultiPaxosNode} from '/src/consensus/paxos.mjs';
import {createMemoryAcceptorStore} from '/src/consensus/storage.mjs';

const statusEl = document.getElementById('status');

function waitIceComplete(pc) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const onState = () => {
      if (pc.iceGatheringState === 'complete') {
        pc.removeEventListener('icegatheringstatechange', onState);
        resolve();
      }
    };
    pc.addEventListener('icegatheringstatechange', onState);
    setTimeout(() => {
      pc.removeEventListener('icegatheringstatechange', onState);
      resolve();
    }, 4000);
  });
}

let node = null;
let myId = null;
const pcs = new Map();
const channels = new Map();
const openPromises = new Map();

function bindChannel(peerId, ch) {
  channels.set(peerId, ch);
  const p = new Promise((resolve, reject) => {
    if (ch.readyState === 'open') return resolve('open');
    ch.addEventListener('open', () => resolve('open'), {once: true});
    ch.addEventListener('error', () => reject(new Error(`channel error with ${peerId}`)), {once: true});
  });
  openPromises.set(peerId, p);
  ch.addEventListener('message', (ev) => {
    if (typeof ev.data === 'string' && node) {
      node.receive(ev.data);
    }
  });
  const drop = () => {
    if (channels.get(peerId) === ch) channels.delete(peerId);
  };
  ch.addEventListener('close', drop);
  ch.addEventListener('error', drop);
}

function disconnectAll() {
  for (const ch of channels.values()) {
    try { ch.close(); } catch {}
  }
  for (const pc of pcs.values()) {
    try { pc.close(); } catch {}
  }
  channels.clear();
  pcs.clear();
  openPromises.clear();
  if (statusEl) statusEl.textContent = `${myId ?? 'peer'}: disconnected`;
}

window.paxosLab = {
  init({clusterId, nodeId, members, roundTimeoutMs = 250, maxRetries = 3}) {
    disconnectAll();
    myId = nodeId;
    const store = createMemoryAcceptorStore();
    node = new MultiPaxosNode({
      clusterId,
      nodeId,
      members,
      store,
      consent: true,
      roundTimeoutMs,
      maxRetries,
      send(targetId, wire) {
        if (targetId === myId) {
          queueMicrotask(() => node?.receive(wire));
          return;
        }
        const ch = channels.get(targetId);
        if (ch && ch.readyState === 'open') {
          try { ch.send(wire); } catch {}
        }
      }
    });
    if (statusEl) statusEl.textContent = `${myId}: ready`;
    return {nodeId: myId, members};
  },

  async createOffer(peerId) {
    const pc = new RTCPeerConnection({iceServers: []});
    pcs.set(peerId, pc);
    const ch = pc.createDataChannel('synapse-paxos', {ordered: true});
    bindChannel(peerId, ch);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitIceComplete(pc);
    return JSON.stringify(pc.localDescription);
  },

  async acceptOffer(peerId, offerJson) {
    const pc = new RTCPeerConnection({iceServers: []});
    pcs.set(peerId, pc);
    const waitDc = new Promise((resolve, reject) => {
      pc.addEventListener('datachannel', (ev) => {
        if (ev.channel.label !== 'synapse-paxos') {
          reject(new Error('Unexpected datachannel label'));
          return;
        }
        bindChannel(peerId, ev.channel);
        resolve();
      }, {once: true});
    });
    await pc.setRemoteDescription(JSON.parse(offerJson));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await waitIceComplete(pc);
    // Keep waitDc registered; waitOpen() awaits actual open event.
    openPromises.set(peerId, waitDc.then(() => openPromises.get(peerId)));
    return JSON.stringify(pc.localDescription);
  },

  async acceptAnswer(peerId, answerJson) {
    const pc = pcs.get(peerId);
    if (!pc) throw new Error(`Missing RTCPeerConnection for ${peerId}`);
    await pc.setRemoteDescription(JSON.parse(answerJson));
    await openPromises.get(peerId);
    return 'open';
  },

  async waitOpen(peerIds) {
    await Promise.all(peerIds.map((id) => openPromises.get(id)));
    return 'all-open';
  },

  async electLeader() {
    const res = await node.electLeader();
    if (statusEl) statusEl.textContent = `${myId}: leader r${res.leaderBallot.round}`;
    return res;
  },

  async propose(value) {
    try {
      const res = await node.propose(value);
      if (statusEl) statusEl.textContent = `${myId}: committed slot ${res.slot}`;
      return {ok: true, ...res};
    } catch (err) {
      if (statusEl) statusEl.textContent = `${myId}: failed (${err.message})`;
      return {ok: false, error: err.message};
    }
  },

  requestSync(fromSlot = 0) {
    node.requestSync(fromSlot);
  },

  disconnectAll,

  state() {
    return {
      nodeId: myId,
      stats: node.stats(),
      committedLog: node.committedLog(),
      openPeers: [...channels.entries()].filter(([, c]) => c.readyState === 'open').map(([k]) => k)
    };
  }
};

addEventListener('pagehide', disconnectAll);
