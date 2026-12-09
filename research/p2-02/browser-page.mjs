import {createIdentity, encode64} from '../../src/identity/identity.mjs';
import {PeerLab} from '../../src/transport/session.mjs';
import {answerViaMailbox, offerViaMailbox} from '../../src/discovery/rendezvous.mjs';
import {openProfileStore} from '../p2-01b/profile-store.mjs';
import {ResearchProfileExchange} from './profile-exchange.mjs';

const encoder = new TextEncoder();
const MAX_TTL_MS = 60 * 60 * 1000;

function fixedNetworkId() {
  return encode64(new Uint8Array(32).fill(7));
}

export function installP2ProfileExchangePage() {
  let identity = null;
  let networkId = null;
  let dbName = null;
  let store = null;
  let peer = null;
  let remotePeerId = null;
  let exchange = null;
  let clockMs = Date.now();
  let storeConsent = false;
  let sendConsent = false;
  let receiveConsent = false;
  let receiveDisclosure = false;
  const admitted = new Set();
  const hooks = {
    revokeReceiveBeforePut: false,
    beforePut: () => {
      if (hooks.revokeReceiveBeforePut) {
        hooks.revokeReceiveBeforePut = false;
        receiveConsent = false;
      }
    }
  };

  async function initialize(name) {
    if (identity) throw new Error('profile-exchange-already-initialized');
    identity = await createIdentity();
    networkId = fixedNetworkId();
    dbName = name;
    return {peerId: identity.peerId, networkId};
  }

  async function openStore({provision = false} = {}) {
    if (!identity) throw new Error('profile-exchange-not-initialized');
    if (store) throw new Error('profile-store-already-open');
    store = await openProfileStore({
      networkId,
      localRootPeerId: identity.peerId,
      dbName,
      provision,
      allow: () => storeConsent,
      clock: () => clockMs,
      testHooks: hooks
    });
    return 'opened';
  }

  async function closeStore() {
    if (!store) return;
    const current = store;
    store = null;
    await current.close();
  }

  function pin(peerId) {
    admitted.add(peerId);
    return peerId;
  }

  function setConsent(value) {
    if (!value || typeof value !== 'object') throw new TypeError('consent options required');
    if (Object.hasOwn(value, 'store')) {
      if (typeof value.store !== 'boolean') throw new TypeError('store consent must be boolean');
      storeConsent = value.store;
    }
    if (Object.hasOwn(value, 'send')) {
      if (typeof value.send !== 'boolean') throw new TypeError('send consent must be boolean');
      sendConsent = value.send;
    }
    if (Object.hasOwn(value, 'receive')) {
      if (typeof value.receive !== 'boolean') throw new TypeError('receive consent must be boolean');
      receiveConsent = value.receive;
    }
    if (Object.hasOwn(value, 'disclosure')) {
      if (typeof value.disclosure !== 'boolean') throw new TypeError('disclosure consent must be boolean');
      receiveDisclosure = value.disclosure;
    }
  }

  function setClock(value) {
    clockMs = value;
  }

  async function createPeer(peerId) {
    if (!identity || peer) throw new Error('invalid-profile-peer-state');
    if (!admitted.has(peerId)) throw new Error('profile-peer-not-admitted');
    remotePeerId = peerId;
    peer = new PeerLab(identity, peerId, {
      inboundAuthorization: {check: () => receiveConsent && receiveDisclosure && admitted.has(peerId)},
      outboundAuthorization: {check: () => sendConsent && admitted.has(peerId)}
    });
    return {peerId, session: peer.session};
  }

  function attachExchange() {
    if (!peer || !store || !remotePeerId || exchange) throw new Error('invalid-profile-exchange-state');
    exchange = new ResearchProfileExchange(identity, networkId, store, {
      clock: () => clockMs,
      allowAdmission: ({peerId}) => admitted.has(peerId),
      allowSend: ({peerId}) => sendConsent && admitted.has(peerId),
      allowReceive: ({peerId}) => receiveConsent && receiveDisclosure && admitted.has(peerId)
    });
    return exchange.attach(remotePeerId, peer.protocol);
  }

  async function makeProfile({
    seq = 1,
    alias = 'alice-profile',
    bio = 'Synthetic profile for authenticated exchange',
    withdrawn = false,
    maxSize = false,
    alternateSigner = false
  } = {}) {
    if (!identity) throw new Error('profile-exchange-not-initialized');
    const signer = alternateSigner ? await createIdentity() : identity;
    const issued = Math.max(0, clockMs - 1000);
    const body = {
      v: 1,
      network: networkId,
      root: signer.peerId,
      seq,
      issued,
      expires: withdrawn ? 0 : issued + MAX_TTL_MS,
      alias: withdrawn ? '' : (maxSize ? 'a'.repeat(24) : alias),
      bio: withdrawn ? '' : (maxSize ? '\\'.repeat(256) : bio),
      withdrawn
    };
    const signedBytes = encoder.encode(JSON.stringify([
      'synapse/p2/profile/v1', body.v, body.network, body.root, body.seq,
      body.issued, body.expires, body.alias, body.bio, body.withdrawn
    ]));
    const signature = new Uint8Array(await crypto.subtle.sign(
      {name: 'ECDSA', hash: 'SHA-256'},
      signer.privateKey,
      signedBytes
    ));
    const wire = JSON.stringify({
      body,
      rootSpki: signer.spki,
      signature: encode64(signature)
    });
    return {
      wire,
      rootPeerId: signer.peerId,
      body,
      wireBytes: encoder.encode(wire).byteLength
    };
  }

  async function publish(profile) {
    if (!exchange || !remotePeerId) throw new Error('profile-exchange-not-attached');
    return exchange.publish(remotePeerId, profile.wire);
  }

  function rawSend(wire) {
    if (!peer || !peer.protocol) throw new Error('profile-peer-not-open');
    peer.protocol.sendDiscovery(wire);
    return 'queued';
  }

  async function inspectScope() {
    const request = indexedDB.open(dbName, 1);
    const db = await new Promise((resolve, reject) => {
      request.addEventListener('success', () => resolve(request.result), {once: true});
      request.addEventListener('error', () => reject(request.error), {once: true});
    });
    const transaction = db.transaction('scopes', 'readonly');
    const done = new Promise((resolve, reject) => {
      transaction.addEventListener('complete', resolve, {once: true});
      transaction.addEventListener('abort', () => reject(transaction.error), {once: true});
    });
    const scopeKey = JSON.stringify([networkId, identity.peerId]);
    const requestRow = transaction.objectStore('scopes').get(scopeKey);
    const state = await new Promise((resolve, reject) => {
      requestRow.addEventListener('success', () => resolve(requestRow.result), {once: true});
      requestRow.addEventListener('error', () => reject(requestRow.error), {once: true});
    });
    await done;
    db.close();
    return state ?? null;
  }

  async function safe(callback) {
    try {
      return {ok: true, value: await callback()};
    } catch (error) {
      return {ok: false, error: String(error?.message ?? error)};
    }
  }

  function endConnection() {
    exchange?.close();
    exchange = null;
    peer?.close('P2-02 browser experiment reset');
    peer = null;
    remotePeerId = null;
    return true;
  }

  const api = {
    initialize,
    openStore,
    closeStore,
    pin,
    setConsent,
    setClock,
    createPeer,
    attachExchange,
    makeProfile,
    publish,
    rawSend,
    inspectScope,
    read(rootPeerId) {
      if (!store) throw new Error('profile-store-not-open');
      return store.read(rootPeerId);
    },
    setRevokeReceiveBeforePut(value) { hooks.revokeReceiveBeforePut = value; },
    events() { return exchange?.events() ?? []; },
    peerState() {
      return peer ? {
        state: peer.state,
        closed: peer.closed,
        protocolReady: peer.protocol?.ready ?? false,
        protocolClosed: peer.protocol?.closed ?? true,
        discoveryReceived: peer.protocol?.discoveryReceived ?? 0,
        discoverySent: peer.protocol?.discoverySent ?? 0
      } : null;
    },
    offerViaMailbox(mailbox) {
      if (!peer) throw new Error('profile-peer-not-open');
      return offerViaMailbox(peer, mailbox, {allow: () => true}).then(() => 'ready');
    },
    answerViaMailbox(mailbox) {
      if (!peer) throw new Error('profile-peer-not-open');
      return answerViaMailbox(peer, mailbox, {allow: () => true}).then(() => 'ready');
    },
    endConnection,
    safe
  };

  return Object.freeze(api);
}
