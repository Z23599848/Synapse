import {createIdentity} from '/src/identity/identity.mjs';
import {PeerLab} from '/src/transport/session.mjs';
import {createIndexedDBAcceptorStore, createMemoryAcceptorStore} from '/src/consensus/storage.mjs';
import {createAuthenticatedMultiPaxos} from '/src/consensus/peerlab-bridge.mjs';
import {createEncryptionKeypair, signProfile, verifyProfile} from '/src/social/profile.mjs';
import {decryptMessage, encryptMessage} from '/src/social/e2ee.mjs';
import {Blocklist, signAbuseReport} from '/src/social/abuse.mjs';
import {openSocialStore} from '/src/social/storage.mjs';
import {PaxosSocialMailbox} from '/src/social/paxos-mailbox.mjs';

const statusEl = document.getElementById('status');
const setStatus = (msg) => {
  if (statusEl) statusEl.textContent = msg;
};

let identity = null;
let encPair = null;
let memStore = null;
let idbPaxos = null;
let socialStore = null;
let persistQueue = Promise.resolve();
let paxosNode = null;
let bridge = null;
let mailbox = null;
const peerLabs = new Map();
const dedupSet = new Set();

function openKeyDb() {
  return new Promise((resolve, reject) => {
    const req = globalThis.indexedDB.open('synapse-social-keys-v1', 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains('keys')) {
        req.result.createObjectStore('keys');
      }
    };
    req.onerror = () => reject(req.error ?? new Error('Failed opening keys DB'));
    req.onsuccess = () => resolve(req.result);
  });
}

async function idbGetKey(db, key) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('keys', 'readonly');
    const req = tx.objectStore('keys').get(key);
    tx.oncomplete = () => resolve(req.result ?? null);
    tx.onerror = () => reject(tx.error ?? new Error('Key read error'));
  });
}

async function idbPutKey(db, key, val) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('keys', 'readwrite');
    tx.objectStore('keys').put(val, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Key write error'));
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

function detachAndClosePeer(remotePeerId) {
  const prev = peerLabs.get(remotePeerId);
  if (prev) {
    try { prev.close('reconnect'); } catch {}
    peerLabs.delete(remotePeerId);
  }
  try { bridge?.detach(remotePeerId); } catch {}
}

window.__socialLab = {
  async initKeys(role) {
    const db = await openKeyDb();
    try {
      const storageKey = `bundle:${role}`;
      const existing = await idbGetKey(db, storageKey);
      if (existing) {
        identity = existing.identity;
        encPair = existing.encPair;
        setStatus(`Restored identity for ${role}: ${identity.peerId.slice(0, 10)}`);
        return {peerId: identity.peerId, encSpki: encPair.encSpki, restored: true};
      }
      identity = await createIdentity();
      encPair = await createEncryptionKeypair();
      await idbPutKey(db, storageKey, {identity, encPair});
      setStatus(`Generated identity for ${role}: ${identity.peerId.slice(0, 10)}`);
      return {peerId: identity.peerId, encSpki: encPair.encSpki, restored: false};
    } finally {
      db.close();
    }
  },

  async setupCluster({clusterId, members, scope}) {
    if (!identity || !encPair) throw new Error('Call initKeys() first');
    for (const remoteId of [...peerLabs.keys()]) {
      detachAndClosePeer(remoteId);
    }
    bridge?.detachAll();
    idbPaxos?.close();
    socialStore?.close();

    memStore = createMemoryAcceptorStore();
    idbPaxos = await createIndexedDBAcceptorStore({dbName: 'synapse-social-paxos-v1', scope});
    await idbPaxos.loadInto(memStore);
    socialStore = await openSocialStore({dbName: 'synapse-social-store-v1', scope, quotaBytes: 65536, consent: true});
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
          await idbPaxos.persistFrom(tmp);
        });
      }
    });
    paxosNode = wired.node;
    bridge = wired.bridge;
    mailbox = new PaxosSocialMailbox({node: paxosNode});
    setStatus(`Cluster ${scope} ready (${members.length} peers)`);
    return {peerId: identity.peerId, scope};
  },

  async createOffer(remotePeerId) {
    detachAndClosePeer(remotePeerId);
    const peer = new PeerLab(identity, remotePeerId, {
      iceServers: [],
      onStatus: () => {
        if (peer.closed) {
          try { bridge?.detach(remotePeerId); } catch {}
        }
      }
    });
    peerLabs.set(remotePeerId, peer);
    return peer.offer();
  },

  async acceptOffer(remotePeerId, offer) {
    detachAndClosePeer(remotePeerId);
    const peer = new PeerLab(identity, remotePeerId, {
      iceServers: [],
      onStatus: () => {
        if (peer.closed) {
          try { bridge?.detach(remotePeerId); } catch {}
        }
      }
    });
    peerLabs.set(remotePeerId, peer);
    return peer.answer(offer);
  },

  async acceptAnswer(remotePeerId, answer) {
    const peer = peerLabs.get(remotePeerId);
    if (!peer) throw new Error(`Missing PeerLab for ${remotePeerId}`);
    await peer.accept(answer);
    return true;
  },

  async waitReadyAndAttach(remotePeerId, timeoutMs = 15000) {
    const peer = peerLabs.get(remotePeerId);
    if (!peer) throw new Error(`Missing PeerLab for ${remotePeerId}`);
    await waitForCondition(() => peer.state === 'ready', timeoutMs, `PeerLab ready (${remotePeerId})`);
    try { bridge.detach(remotePeerId); } catch {}
    bridge.attach(peer.protocol);
    return true;
  },

  async electLeader() {
    await paxosNode.electLeader();
    return true;
  },

  async createMySignedProfile({displayName, bio, seq = 1}) {
    const prof = await signProfile(identity, {displayName, bio, encSpki: encPair.encSpki, seq});
    await socialStore.saveOwnProfile(prof);
    return prof;
  },

  async publishProfile(signedProfile) {
    const res = await mailbox.publishProfile(signedProfile);
    await persistQueue;
    return res;
  },

  async syncVerifiedProfilesToLocalStore() {
    const snap = mailbox.snapshot();
    for (const p of snap.profiles) {
      const verified = await verifyProfile(p);
      await socialStore.savePeerProfile(verified);
    }
    return snap.profiles.length;
  },

  disconnectAllPeers() {
    for (const remoteId of [...peerLabs.keys()]) {
      detachAndClosePeer(remoteId);
    }
    bridge?.detachAll();
    setStatus('Disconnected all WebRTC peers (offline)');
    return true;
  },

  async sendEncryptedOfflineMessage({recipientPeerId, plaintext, ttlMs = 120000}) {
    const profile = mailbox.getProfile(recipientPeerId) || socialStore.getPeerProfile(recipientPeerId);
    if (!profile) throw new Error(`Missing profile for ${recipientPeerId}`);
    const envelope = await encryptMessage({
      senderIdentity: identity,
      recipientProfile: profile,
      plaintext,
      ttlMs
    });
    const postRes = await mailbox.postEncryptedMessage(envelope);
    await persistQueue;
    return {postRes, msgId: envelope.msgId, envelopeJsonContainsPlaintext: JSON.stringify(envelope).includes(plaintext)};
  },

  async tryUnauthorizedDecrypt(targetRecipientPeerId) {
    const inbox = mailbox.fetchInbox(targetRecipientPeerId);
    if (inbox.length === 0) throw new Error('No envelope found for unauthorized decrypt check');
    try {
      await decryptMessage({
        envelope: inbox[0],
        recipientIdentity: identity,
        recipientEncPrivateKey: encPair.privateKey,
        dedupSet: new Set()
      });
      return {rejected: false};
    } catch (err) {
      return {rejected: true, message: err.message};
    }
  },

  async syncAndWaitInbox({expectedCount = 1, timeoutMs = 8000} = {}) {
    paxosNode.requestSync(0);
    await waitForCondition(
      () => (mailbox.fetchInbox(identity.peerId).length >= expectedCount ? true : false),
      timeoutMs,
      `inbox >= ${expectedCount}`
    );
    await persistQueue;
    return mailbox.fetchInbox(identity.peerId).length;
  },

  async receiveAndPersistInbox() {
    const inbox = mailbox.fetchInbox(identity.peerId);
    const decrypted = [];
    for (const env of inbox) {
      const res = await decryptMessage({
        envelope: env,
        recipientIdentity: identity,
        recipientEncPrivateKey: encPair.privateKey,
        dedupSet
      });
      await socialStore.saveMessage(res);
      decrypted.push(res);
    }
    // Verify duplicate decrypt attempt fails closed
    let duplicateRejected = false;
    if (inbox.length > 0) {
      try {
        await decryptMessage({
          envelope: inbox[0],
          recipientIdentity: identity,
          recipientEncPrivateKey: encPair.privateKey,
          dedupSet
        });
      } catch (err) {
        duplicateRejected = err.message.includes('duplicate-message');
      }
    }
    return {decrypted, duplicateRejected, localStats: socialStore.stats()};
  },

  async ackDeliveredMessage({recipientPeerId, msgId}) {
    const res = await mailbox.ackMessage({recipientPeerId, msgId});
    await persistQueue;
    return res;
  },

  async verifyReloadStorageAndBlocklist({blockedSenderId, sampleMsgId, senderIdentitySample}) {
    const reloaded = await socialStore.reload();
    const deleted = await socialStore.deleteMessage(sampleMsgId);
    const afterDelete = socialStore.listMessages().length;

    // Test blocklist dropping message from blockedSenderId before decryption
    const bl = new Blocklist();
    bl.block(blockedSenderId, 'spam', {selfPeerId: identity.peerId});
    await socialStore.saveBlocklist(bl.serialize());

    const fakeEnv = await encryptMessage({
      senderIdentity: identity, // encrypt to another profile? We test direct decrypt against blocked peer via Carol or synthetic check
      recipientProfile: socialStore.getPeerProfile(blockedSenderId),
      plaintext: 'probe'
    });
    // Actually verify local Blocklist blocks senderId directly:
    let blockedError = null;
    try {
      await decryptMessage({
        envelope: {...fakeEnv, senderPeerId: blockedSenderId, recipientPeerId: identity.peerId},
        recipientIdentity: identity,
        recipientEncPrivateKey: encPair.privateKey,
        dedupSet: new Set(),
        blocklist: bl
      });
    } catch (err) {
      blockedError = err.message;
    }

    return {
      reloadedOwnPeerId: reloaded.ownProfile?.body?.peerId ?? null,
      reloadedPeerCount: Object.keys(reloaded.peerProfiles ?? {}).length,
      reloadedMsgCount: reloaded.messages?.length ?? 0,
      deleted,
      afterDelete,
      blockedError
    };
  },

  async testWipeLocalStore() {
    await socialStore.wipeAll();
    const after = await socialStore.reload();
    return {
      ownProfile: after.ownProfile,
      messageCount: after.messages.length,
      peerProfileCount: Object.keys(after.peerProfiles).length
    };
  },

  async submitAbuseReport({accusedPeerId, reason = 'spam', evidenceDigest}) {
    const report = await signAbuseReport(identity, {accusedPeerId, reason, evidenceDigest});
    const res = await mailbox.submitAbuseReport(report);
    await persistQueue;
    return res;
  },

  async createAbuseReportForLeader({accusedPeerId, reason = 'spam', evidenceDigest}) {
    return signAbuseReport(identity, {accusedPeerId, reason, evidenceDigest});
  },

  async submitSignedAbuseReport(report) {
    const res = await mailbox.submitAbuseReport(report);
    await persistQueue;
    return res;
  },

  async snapshot() {
    await persistQueue;
    return {
      mailbox: mailbox ? mailbox.snapshot() : null,
      localStats: socialStore ? socialStore.stats() : null,
      paxosStats: paxosNode ? paxosNode.stats() : null
    };
  },

  close() {
    for (const remoteId of [...peerLabs.keys()]) {
      detachAndClosePeer(remoteId);
    }
    bridge?.detachAll();
    idbPaxos?.close();
    socialStore?.close();
  }
};
