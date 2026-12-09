// Authenticated PeerLab/LabChannel transport binding for Synapse Paxos consensus.
// Pure ESM, zero dependencies. Leaves src/transport/session.mjs unmodified.
import {authenticatedPeerBinding} from '../transport/session.mjs';
import {assertValidPeerId} from './ballot.mjs';
import {createMemoryAcceptorStore} from './storage.mjs';
import {decodePaxosFrame, MAX_SLOTS} from './wire.mjs';
import {MultiPaxosNode} from './paxos.mjs';

export const MAX_PEERLAB_PAXOS_BYTES = 3000;

const CLUSTER_RE = /^[A-Za-z0-9._-]{1,64}$/;
const utf8 = new TextEncoder();

export class PeerLabConsensusBridge {
  constructor({clusterId, localPeerId, members, onFrame, consent = true} = {}) {
    if (consent !== true) {
      throw new Error('Explicit consent required for PeerLabConsensusBridge');
    }
    if (typeof clusterId !== 'string' || !CLUSTER_RE.test(clusterId)) {
      throw new TypeError('Invalid clusterId');
    }
    assertValidPeerId(localPeerId, 'localPeerId');
    if (!Array.isArray(members) || members.length === 0) {
      throw new TypeError('Non-empty members array required');
    }
    const allowedPeers = new Set();
    for (const m of members) {
      assertValidPeerId(m, 'member');
      if (allowedPeers.has(m)) throw new TypeError(`Duplicate member: ${m}`);
      allowedPeers.add(m);
    }
    if (!allowedPeers.has(localPeerId)) {
      throw new TypeError('localPeerId must be in members');
    }
    if (typeof onFrame !== 'function') {
      throw new TypeError('onFrame(wire, decoded) callback required');
    }

    this.clusterId = clusterId;
    this.localPeerId = localPeerId;
    this.allowedPeers = allowedPeers;
    this.onFrame = onFrame;
    this.links = new Map(); // authenticated remotePeerId -> LabChannel
    this._stats = {
      sent: 0,
      received: 0,
      spoofRejected: 0,
      decodeRejected: 0,
      oversizeRejected: 0,
      detached: 0
    };
  }

  attach(link) {
    const binding = authenticatedPeerBinding(link);
    if (!binding || !link || !link.ready || link.closed) {
      throw new Error('Authenticated ready LabChannel required');
    }
    if (binding.local !== this.localPeerId) {
      throw new Error('LabChannel local identity mismatch');
    }
    if (!this.allowedPeers.has(binding.peerId) || binding.peerId === this.localPeerId) {
      throw new Error('Peer is not an authorized remote cluster member');
    }
    if (this.links.has(binding.peerId)) {
      throw new Error(`Peer ${binding.peerId} is already attached`);
    }
    link.setDiscoveryHandler((payload) => this.#handleInbound(binding.peerId, payload));
    this.links.set(binding.peerId, link);
    return {peerId: binding.peerId};
  }

  #handleInbound(authenticatedRemoteId, payload) {
    if (!this.links.has(authenticatedRemoteId)) {
      return {ok: false, reason: 'detached'};
    }
    let decoded;
    try {
      decoded = decodePaxosFrame(payload, {
        clusterId: this.clusterId,
        allowedPeers: this.allowedPeers
      });
    } catch (err) {
      this._stats.decodeRejected++;
      return {ok: false, reason: 'decode-rejected', error: err.message};
    }
    if (decoded.from !== authenticatedRemoteId) {
      this._stats.spoofRejected++;
      return {ok: false, reason: 'sender-spoof-rejected'};
    }
    this._stats.received++;
    this.onFrame(payload, decoded);
    return {ok: true};
  }

  send(targetPeerId, wire) {
    if (typeof wire !== 'string' || wire.length === 0) {
      throw new TypeError('Encoded Paxos wire string required');
    }
    if (targetPeerId === this.localPeerId) {
      this._stats.sent++;
      queueMicrotask(() => this.onFrame(wire));
      return true;
    }
    if (utf8.encode(wire).byteLength > MAX_PEERLAB_PAXOS_BYTES) {
      this._stats.oversizeRejected++;
      throw new RangeError('Paxos frame exceeds PeerLab discovery limit');
    }
    const link = this.links.get(targetPeerId);
    if (!link || !link.ready || link.closed) {
      if (link?.closed) {
        this.links.delete(targetPeerId);
        this._stats.detached++;
      }
      return false;
    }
    try {
      link.sendDiscovery(wire);
      this._stats.sent++;
      return true;
    } catch {
      this.links.delete(targetPeerId);
      this._stats.detached++;
      return false;
    }
  }

  detach(peerId) {
    if (this.links.delete(peerId)) {
      this._stats.detached++;
      return true;
    }
    return false;
  }

  detachAll() {
    const count = this.links.size;
    this.links.clear();
    this._stats.detached += count;
    return count;
  }

  stats() {
    return {
      localPeerId: this.localPeerId,
      attachedPeers: [...this.links.keys()],
      ...this._stats
    };
  }
}

export function createAuthenticatedMultiPaxos({
  clusterId,
  localPeerId,
  members,
  store = createMemoryAcceptorStore(),
  consent = true,
  maxSlots = MAX_SLOTS,
  maxRetries = 6,
  roundTimeoutMs = 300,
  onCommit = null,
  onPersist = null
} = {}) {
  let nodeRef = null;
  const bridge = new PeerLabConsensusBridge({
    clusterId,
    localPeerId,
    members,
    consent,
    onFrame: (wire) => nodeRef?.receive(wire)
  });
  const node = new MultiPaxosNode({
    clusterId,
    nodeId: localPeerId,
    members,
    store,
    consent,
    maxSlots,
    maxRetries,
    roundTimeoutMs,
    onCommit,
    onPersist,
    send: (targetId, wire) => bridge.send(targetId, wire)
  });
  nodeRef = node;
  return {node, bridge};
}
