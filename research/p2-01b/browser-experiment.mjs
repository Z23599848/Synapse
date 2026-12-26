import {openProfileStore, PROFILE_STORE_LIMITS} from './profile-store.mjs';

function bytesToBase64Url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

const fixedFingerprint = (fill) => bytesToBase64Url(new Uint8Array(32).fill(fill));

export function installP201bPageApi() {
  let store = null;
  let clockMs = Date.now();
  let consent = true;
  let config = {
    dbName: 'synapse-p2-01b-lab',
    networkId: fixedFingerprint(0),
    localRootPeerId: fixedFingerprint(1)
  };
  let profileCounter = 0;
  const identities = new Map();
  const snapshotEvents = [];
  const hooks = {
    abortAfterPut: false,
    holdNextSnapshot: false,
    revokeConsentOnSnapshot: false,
    afterSnapshot: async (info) => {
      snapshotEvents.push({...info});
      if (hooks.revokeConsentOnSnapshot) {
        hooks.revokeConsentOnSnapshot = false;
        consent = false;
      }
      if (hooks.holdNextSnapshot) {
        hooks.holdNextSnapshot = false;
        window.__p2SnapshotBarrier = {...info, blocked: true};
        await new Promise((resolve) => { window.__p2ReleaseSnapshot = resolve; });
      }
    }
  };

  async function makeProfile({identityRoot = null, seq = 1, maxSize = false, alias, bio} = {}) {
    let identity = identityRoot ? identities.get(identityRoot) : null;
    if (!identity) {
      const pair = await crypto.subtle.generateKey({name: 'ECDSA', namedCurve: 'P-256'}, true, ['sign', 'verify']);
      const rootSpkiBytes = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey));
      const rootPeerId = bytesToBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', rootSpkiBytes)));
      identity = {pair, rootPeerId, rootSpki: bytesToBase64Url(rootSpkiBytes)};
      identities.set(rootPeerId, identity);
    }

    const issued = Math.max(0, clockMs - 1000);
    const body = {
      v: 1,
      network: config.networkId,
      root: identity.rootPeerId,
      seq,
      issued,
      expires: issued + 60 * 60 * 1000,
      alias: alias ?? (maxSize ? 'a'.repeat(24) : `user-${++profileCounter}`),
      bio: bio ?? (maxSize ? '\\'.repeat(256) : 'Synthetic profile fixture'),
      withdrawn: false
    };
    const signedBytes = new TextEncoder().encode(JSON.stringify([
      'synapse/p2/profile/v1', body.v, body.network, body.root, body.seq,
      body.issued, body.expires, body.alias, body.bio, body.withdrawn
    ]));
    const signature = new Uint8Array(await crypto.subtle.sign(
      {name: 'ECDSA', hash: 'SHA-256'}, identity.pair.privateKey, signedBytes
    ));
    const wire = JSON.stringify({body, rootSpki: identity.rootSpki, signature: bytesToBase64Url(signature)});
    return {wire, rootPeerId: identity.rootPeerId, body, wireBytes: new TextEncoder().encode(wire).byteLength};
  }

  async function inspectScope(dbName = config.dbName) {
    const request = indexedDB.open(dbName, 1);
    const db = await new Promise((resolve, reject) => {
      request.addEventListener('success', () => resolve(request.result), {once: true});
      request.addEventListener('error', () => reject(request.error), {once: true});
    });
    const tx = db.transaction('scopes', 'readonly');
    const done = new Promise((resolve, reject) => {
      tx.addEventListener('complete', resolve, {once: true});
      tx.addEventListener('abort', () => reject(tx.error), {once: true});
    });
    const scopeKey = JSON.stringify([config.networkId, config.localRootPeerId]);
    const get = tx.objectStore('scopes').get(scopeKey);
    const state = await new Promise((resolve, reject) => {
      get.addEventListener('success', () => resolve(get.result), {once: true});
      get.addEventListener('error', () => reject(get.error), {once: true});
    });
    await done;
    db.close();
    return state ?? null;
  }

  async function createEmptyDatabase(dbName) {
    const request = indexedDB.open(dbName, 1);
    request.addEventListener('upgradeneeded', () => {
      request.result.createObjectStore('scopes', {keyPath: 'scopeKey'});
    }, {once: true});
    const db = await new Promise((resolve, reject) => {
      request.addEventListener('success', () => resolve(request.result), {once: true});
      request.addEventListener('error', () => reject(request.error), {once: true});
    });
    db.close();
  }

  async function corruptRevision(dbName, revision) {
    const request = indexedDB.open(dbName, 1);
    const db = await new Promise((resolve, reject) => {
      request.addEventListener('success', () => resolve(request.result), {once: true});
      request.addEventListener('error', () => reject(request.error), {once: true});
    });
    const tx = db.transaction('scopes', 'readwrite');
    const done = new Promise((resolve, reject) => {
      tx.addEventListener('complete', resolve, {once: true});
      tx.addEventListener('abort', () => reject(tx.error), {once: true});
    });
    const scopeKey = JSON.stringify([config.networkId, config.localRootPeerId]);
    const store = tx.objectStore('scopes');
    const get = store.get(scopeKey);
    get.addEventListener('success', () => {
      const state = get.result;
      state.revision = revision;
      store.put(state);
    }, {once: true});
    await done;
    db.close();
  }

  async function deleteDatabase(dbName) {
    const request = indexedDB.deleteDatabase(dbName);
    await new Promise((resolve, reject) => {
      request.addEventListener('success', resolve, {once: true});
      request.addEventListener('error', () => reject(request.error), {once: true});
      request.addEventListener('blocked', () => reject(new Error('delete-blocked')), {once: true});
    });
  }

  async function safe(callback) {
    try {
      return {ok: true, value: await callback()};
    } catch (error) {
      return {ok: false, error: String(error?.message ?? error)};
    }
  }

  const api = {
    limits: PROFILE_STORE_LIMITS,
    setConfig(next) {
      config = {...config, ...next};
      return {...config};
    },
    setConsent(value) { consent = value; },
    setClock(value) { clockMs = value; },
    getClock() { return clockMs; },
    clearSnapshotEvents() { snapshotEvents.length = 0; },
    getSnapshotEvents() { return snapshotEvents.map((x) => ({...x})); },
    setHoldNextSnapshot(value) { hooks.holdNextSnapshot = value; window.__p2SnapshotBarrier = null; },
    setRevokeConsentOnSnapshot(value) { hooks.revokeConsentOnSnapshot = value; },
    releaseSnapshot() { window.__p2ReleaseSnapshot?.(); window.__p2ReleaseSnapshot = null; },
    setAbortAfterPut(value) { hooks.abortAfterPut = value; },
    createEmptyDatabase,
    async open({provision = false} = {}) {
      if (store) throw new Error('profile-store-already-open');
      store = await openProfileStore({
        ...config,
        provision,
        allow: () => consent,
        clock: () => clockMs,
        testHooks: hooks
      });
      return 'opened';
    },
    async close() {
      if (!store) return;
      const current = store;
      store = null;
      await current.close();
    },
    makeProfile,
    async observe(profile, {readmit = false} = {}) {
      if (!store) throw new Error('profile-store-not-open');
      return store.observe(profile.wire, {rootPeerId: profile.rootPeerId, readmit});
    },
    startObserve(profile, {readmit = false} = {}) {
      if (!store) throw new Error('profile-store-not-open');
      window.__p2LastResult = null;
      store.observe(profile.wire, {rootPeerId: profile.rootPeerId, readmit}).then(
        (value) => { window.__p2LastResult = {ok: true, value}; },
        (error) => { window.__p2LastResult = {ok: false, error: String(error?.message ?? error)}; }
      );
      return 'started';
    },
    async read(rootPeerId) {
      if (!store) throw new Error('profile-store-not-open');
      return store.read(rootPeerId);
    },
    async remove(rootPeerId) {
      if (!store) throw new Error('profile-store-not-open');
      return store.remove(rootPeerId);
    },
    getLastResult() { return window.__p2LastResult; },
    getBarrier() { return window.__p2SnapshotBarrier; },
    inspectScope,
    corruptRevision,
    deleteDatabase,
    safe
  };
  return Object.freeze(api);
}
