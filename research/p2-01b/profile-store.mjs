// Research-only P2-01b IndexedDB profile-store candidate. Not product runtime.
const DB_VERSION = 1;
const STORE_NAME = 'scopes';
const MAX_ROWS = 32;
const MAX_WIRE_BYTES = 1024;
const MAX_SCOPE_WIRE_BYTES = 32768;
const MAX_PROFILE_TTL_MS = 60 * 60 * 1000;
const MAX_FUTURE_ISSUE_MS = 5000;
const TOP_KEYS = ['body', 'rootSpki', 'signature'];
const BODY_KEYS = ['v', 'network', 'root', 'seq', 'issued', 'expires', 'alias', 'bio', 'withdrawn'];

const encoder = new TextEncoder();

function exactKeys(value, expected) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    JSON.stringify(Object.keys(value)) === JSON.stringify(expected);
}

function bytesToBase64Url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(value, expectedLength, label) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error(`invalid-${label}`);
  }
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4);
  let binary;
  try {
    binary = atob(padded);
  } catch {
    throw new Error(`invalid-${label}`);
  }
  const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
  if (bytesToBase64Url(bytes) !== value || (expectedLength !== undefined && bytes.length !== expectedLength)) {
    throw new Error(`invalid-${label}`);
  }
  return bytes;
}

function assertFingerprint(value, label) {
  base64UrlToBytes(value, 32, label);
}

function requireConsent(allow) {
  if (typeof allow !== 'function') throw new TypeError('consent callback required');
  const value = allow();
  if (value !== true || (value && typeof value.then === 'function')) {
    throw new Error('consent-required');
  }
}

function requireAuthorization(authorize) {
  if (typeof authorize !== 'function') throw new TypeError('profile authorization callback required');
  const value = authorize();
  if (value !== true || (value && typeof value.then === 'function')) {
    throw new Error('profile-observation-denied');
  }
}

function readClock(clock, highWaterMs) {
  const now = clock();
  if (!Number.isSafeInteger(now) || now < 0) throw new Error('invalid-clock');
  if (Number.isSafeInteger(highWaterMs) && now < highWaterMs) throw new Error('clock-rollback');
  return now;
}

function digestProfileBytes(bytes) {
  return crypto.subtle.digest('SHA-256', bytes).then((digest) => bytesToBase64Url(new Uint8Array(digest)));
}

export async function verifyProfileWire(wire, {networkId, rootPeerId, nowMs, allowExpired = false}) {
  assertFingerprint(networkId, 'network-id');
  assertFingerprint(rootPeerId, 'root-peer-id');
  if (typeof wire !== 'string' || encoder.encode(wire).byteLength > MAX_WIRE_BYTES) {
    throw new Error('profile-wire-too-large');
  }

  let envelope;
  try {
    envelope = JSON.parse(wire);
  } catch {
    throw new Error('invalid-profile-json');
  }
  if (!exactKeys(envelope, TOP_KEYS) || JSON.stringify(envelope) !== wire || !exactKeys(envelope.body, BODY_KEYS)) {
    throw new Error('noncanonical-profile-wire');
  }

  const body = envelope.body;
  if (
    body.v !== 1 || body.network !== networkId || body.root !== rootPeerId ||
    !Number.isSafeInteger(body.seq) || body.seq < 1 ||
    !Number.isSafeInteger(body.issued) || body.issued < 0 ||
    !Number.isSafeInteger(body.expires) || body.expires < 0 ||
    typeof body.withdrawn !== 'boolean' || typeof body.alias !== 'string' || typeof body.bio !== 'string'
  ) {
    throw new Error('invalid-profile-fields');
  }
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 || body.issued > nowMs + MAX_FUTURE_ISSUE_MS) {
    throw new Error('profile-issued-in-future');
  }
  if (body.withdrawn) {
    if (body.alias !== '' || body.bio !== '' || body.expires !== 0) throw new Error('invalid-withdrawal');
  } else {
    if (
      !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(body.alias) || body.alias.length < 3 || body.alias.length > 24 ||
      body.bio.length > 256 || !/^[\x20-\x7e]*$/.test(body.bio) ||
      body.expires <= body.issued || body.expires - body.issued > MAX_PROFILE_TTL_MS
    ) {
      throw new Error('invalid-active-profile');
    }
    if (!allowExpired && body.expires <= nowMs) {
      throw new Error('profile-not-live');
    }
  }

  const spki = base64UrlToBytes(envelope.rootSpki, 91, 'root-spki');
  const signature = base64UrlToBytes(envelope.signature, 64, 'profile-signature');
  if (await digestProfileBytes(spki) !== rootPeerId) throw new Error('profile-root-pin-mismatch');

  const signedBytes = encoder.encode(JSON.stringify([
    'synapse/p2/profile/v1', body.v, body.network, body.root, body.seq,
    body.issued, body.expires, body.alias, body.bio, body.withdrawn
  ]));
  const key = await crypto.subtle.importKey('spki', spki, {name: 'ECDSA', namedCurve: 'P-256'}, false, ['verify']);
  if (!await crypto.subtle.verify({name: 'ECDSA', hash: 'SHA-256'}, key, signature, signedBytes)) {
    throw new Error('invalid-profile-signature');
  }
  return {
    body: structuredClone(body),
    digest: await digestProfileBytes(signedBytes),
    wireBytes: encoder.encode(wire).byteLength
  };
}

function expectedScopeRow(networkId, localRootPeerId, scopeKey, clockHighWaterMs) {
  return {
    scopeKey,
    version: 1,
    networkId,
    localRootPeerId,
    revision: 0,
    clockHighWaterMs,
    rows: []
  };
}

function assertScopeShape(state, {scopeKey, networkId, localRootPeerId}) {
  const keys = ['scopeKey', 'version', 'networkId', 'localRootPeerId', 'revision', 'clockHighWaterMs', 'rows'];
  if (!exactKeys(state, keys) || state.scopeKey !== scopeKey || state.version !== 1 ||
      state.networkId !== networkId || state.localRootPeerId !== localRootPeerId ||
      !Number.isSafeInteger(state.revision) || state.revision < 0 ||
      !Number.isSafeInteger(state.clockHighWaterMs) || state.clockHighWaterMs < 0 ||
      !Array.isArray(state.rows) || state.rows.length > MAX_ROWS) {
    throw new Error('corrupt-profile-store-state');
  }
  assertFingerprint(state.networkId, 'corrupt-network-id');
  assertFingerprint(state.localRootPeerId, 'corrupt-local-root');
  let previous = '';
  let total = 0;
  for (const row of state.rows) {
    if (!row || typeof row.rootPeerId !== 'string' || row.rootPeerId <= previous ||
        !Number.isSafeInteger(row.sequence) || row.sequence < 1 ||
        typeof row.digest !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(row.digest)) {
      throw new Error('corrupt-profile-store-row');
    }
    assertFingerprint(row.rootPeerId, 'corrupt-profile-root');
    base64UrlToBytes(row.digest, 32, 'corrupt-profile-digest');
    previous = row.rootPeerId;
    if (row.kind === 'removed') {
      if (!exactKeys(row, ['rootPeerId', 'sequence', 'digest', 'kind'])) throw new Error('corrupt-removed-marker');
    } else if (row.kind === 'active' || row.kind === 'withdrawn') {
      if (!exactKeys(row, ['rootPeerId', 'sequence', 'digest', 'kind', 'wire', 'expires'])) {
        throw new Error('corrupt-profile-row');
      }
      if (typeof row.wire !== 'string' || !Number.isSafeInteger(row.expires) || row.expires < 0) {
        throw new Error('corrupt-profile-row');
      }
      const size = encoder.encode(row.wire).byteLength;
      if (size > MAX_WIRE_BYTES) throw new Error('corrupt-profile-row-quota');
      total += size;
    } else {
      throw new Error('corrupt-profile-row-kind');
    }
  }
  if (total > MAX_SCOPE_WIRE_BYTES) throw new Error('corrupt-profile-store-quota');
}

async function verifyStoredRows(state) {
  for (const row of state.rows) {
    if (row.kind === 'removed') continue;
    const verified = await verifyProfileWire(row.wire, {
      networkId: state.networkId,
      rootPeerId: row.rootPeerId,
      nowMs: state.clockHighWaterMs,
      allowExpired: true
    });
    const kind = verified.body.withdrawn ? 'withdrawn' : 'active';
    if (verified.body.seq !== row.sequence || verified.digest !== row.digest ||
        kind !== row.kind || verified.body.expires !== row.expires) {
      throw new Error('corrupt-profile-store-row-mismatch');
    }
  }
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.addEventListener('complete', () => resolve(), {once: true});
    transaction.addEventListener('abort', () => reject(transaction.error ?? new Error('transaction-aborted')), {once: true});
  });
}

function requestValue(request) {
  return new Promise((resolve, reject) => {
    request.addEventListener('success', () => resolve(request.result), {once: true});
    request.addEventListener('error', () => reject(request.error ?? new Error('request-failed')), {once: true});
  });
}

async function openDatabase({factory, dbName, provision}) {
  let upgradeDenied = false;
  const request = factory.open(dbName, DB_VERSION);
  request.addEventListener('upgradeneeded', (event) => {
    if (event.oldVersion !== 0 || provision !== true) {
      upgradeDenied = true;
      request.transaction.abort();
      return;
    }
    request.result.createObjectStore(STORE_NAME, {keyPath: 'scopeKey'});
  });
  const db = await new Promise((resolve, reject) => {
    request.addEventListener('success', () => resolve(request.result), {once: true});
    request.addEventListener('error', () => reject(new Error(upgradeDenied ? 'explicit-provision-required' : 'profile-store-open-failed')), {once: true});
    request.addEventListener('blocked', () => reject(new Error('profile-store-open-blocked')), {once: true});
  });
  if (!db.objectStoreNames.contains(STORE_NAME)) {
    db.close();
    throw new Error('corrupt-profile-store-schema');
  }
  return db;
}

async function readScope(db, scopeKey) {
  const transaction = db.transaction(STORE_NAME, 'readonly');
  const done = transactionDone(transaction);
  const value = await requestValue(transaction.objectStore(STORE_NAME).get(scopeKey));
  await done;
  return value ?? null;
}

function strictWriteTransaction(db) {
  try {
    return db.transaction(STORE_NAME, 'readwrite', {durability: 'strict'});
  } catch {
    throw new Error('strict-indexeddb-durability-unavailable');
  }
}

function cloneState(state) {
  return {
    scopeKey: state.scopeKey,
    version: state.version,
    networkId: state.networkId,
    localRootPeerId: state.localRootPeerId,
    revision: state.revision,
    clockHighWaterMs: state.clockHighWaterMs,
    rows: state.rows.map((row) => ({...row}))
  };
}

function enforceQuota(rows) {
  if (rows.length > MAX_ROWS) throw new Error('profile-row-quota-exceeded');
  let total = 0;
  for (const row of rows) {
    if (row.kind === 'removed') continue;
    const bytes = encoder.encode(row.wire).byteLength;
    if (bytes > MAX_WIRE_BYTES) throw new Error('profile-wire-quota-exceeded');
    total += bytes;
  }
  if (total > MAX_SCOPE_WIRE_BYTES) throw new Error('profile-scope-quota-exceeded');
}

async function commitSnapshot(db, before, after, hooks, authorizeBeforePut) {
  const transaction = strictWriteTransaction(db);
  const done = transactionDone(transaction);
  const objectStore = transaction.objectStore(STORE_NAME);
  try {
    const current = await requestValue(objectStore.get(before.scopeKey));
    if (!current || JSON.stringify(current) !== JSON.stringify(before)) {
      await done;
      return false;
    }
    hooks?.beforePut?.();
    authorizeBeforePut();
    objectStore.put(after);
    if (hooks?.abortAfterPut === true) {
      hooks.abortAfterPut = false;
      transaction.abort();
    }
    await done;
    return true;
  } catch (error) {
    try {
      transaction.abort();
    } catch {}
    await done.catch(() => {});
    throw error;
  }
}

function sortedRows(rows) {
  return [...rows].sort((a, b) => a.rootPeerId < b.rootPeerId ? -1 : a.rootPeerId > b.rootPeerId ? 1 : 0);
}

export async function openProfileStore({
  networkId,
  localRootPeerId,
  provision = false,
  allow,
  clock = () => Date.now(),
  factory = globalThis.indexedDB,
  dbName = 'synapse-lab-profile-v1',
  testHooks = null
}) {
  assertFingerprint(networkId, 'network-id');
  assertFingerprint(localRootPeerId, 'local-root-peer-id');
  if (typeof provision !== 'boolean' || !factory || typeof factory.open !== 'function') {
    throw new TypeError('invalid-profile-store-options');
  }
  requireConsent(allow);
  const scopeKey = JSON.stringify([networkId, localRootPeerId]);
  const db = await openDatabase({factory, dbName, provision});
  let closed = false;
  db.addEventListener('versionchange', () => {
    closed = true;
    db.close();
  });

  try {
    requireConsent(allow);
    let state = await readScope(db, scopeKey);
    if (!state && provision) {
      requireConsent(allow);
      const initial = expectedScopeRow(networkId, localRootPeerId, scopeKey, readClock(clock));
      const transaction = strictWriteTransaction(db);
      const done = transactionDone(transaction);
      transaction.objectStore(STORE_NAME).add(initial);
      await done;
      state = await readScope(db, scopeKey);
    }
    if (!state) throw new Error('profile-scope-missing');
    assertScopeShape(state, {scopeKey, networkId, localRootPeerId});
    await verifyStoredRows(state);
    readClock(clock, state.clockHighWaterMs);
    requireConsent(allow);
  } catch (error) {
    db.close();
    throw error;
  }

  const ensureOpen = () => {
    if (closed) throw new Error('profile-store-closed');
  };
  const loadVerified = async () => {
    const state = await readScope(db, scopeKey);
    if (!state) throw new Error('profile-scope-missing');
    assertScopeShape(state, {scopeKey, networkId, localRootPeerId});
    await verifyStoredRows(state);
    return state;
  };
  const commit = async (mutator, authorize = () => true) => {
    ensureOpen();
    for (let attempt = 0; attempt < 3; attempt++) {
      requireConsent(allow);
      requireAuthorization(authorize);
      const before = await loadVerified();
      const snapshot = cloneState(before);
      const now = readClock(clock, snapshot.clockHighWaterMs);
      await testHooks?.afterSnapshot?.({revision: snapshot.revision, attempt});
      requireAuthorization(authorize);
      const result = await mutator(snapshot, now);
      requireConsent(allow);
      requireAuthorization(authorize);
      const commitTime = readClock(clock, snapshot.clockHighWaterMs);
      if (!Number.isSafeInteger(snapshot.revision + 1)) throw new Error('profile-revision-exhausted');
      const after = {
        ...snapshot,
        revision: snapshot.revision + 1,
        clockHighWaterMs: commitTime,
        rows: sortedRows(result.rows ?? snapshot.rows)
      };
      enforceQuota(after.rows);
      const committed = await commitSnapshot(db, before, after, testHooks, () => {
        requireConsent(allow);
        requireAuthorization(authorize);
      });
      if (!committed) continue;
      requireConsent(allow);
      return result.value;
    }
    throw new Error('profile-store-conflict-retries-exhausted');
  };

  return Object.freeze({
    async observe(wire, {rootPeerId, readmit = false, authorize = () => true} = {}) {
      assertFingerprint(rootPeerId, 'root-peer-id');
      if (typeof readmit !== 'boolean' || typeof authorize !== 'function') throw new TypeError('invalid-observe-options');
      return commit(async (state, now) => {
        const verified = await verifyProfileWire(wire, {networkId, rootPeerId, nowMs: now});
        requireConsent(allow);
        const existingIndex = state.rows.findIndex((row) => row.rootPeerId === rootPeerId);
        const existing = existingIndex === -1 ? null : state.rows[existingIndex];
        if (!existing && state.rows.length >= MAX_ROWS) throw new Error('profile-row-quota-exceeded');
        if (existing && verified.body.seq < existing.sequence) throw new Error('stale-profile-sequence');
        if (existing && verified.body.seq === existing.sequence) {
          if (verified.digest !== existing.digest) throw new Error('profile-sequence-conflict');
          if (existing.kind === 'removed') throw new Error('removed-profile-replay');
          return {rows: state.rows, value: {applied: false, reason: 'idempotent', revision: state.revision + 1}};
        }
        if (existing?.kind === 'removed' && !readmit) throw new Error('profile-readmission-required');
        const row = {
          rootPeerId,
          sequence: verified.body.seq,
          digest: verified.digest,
          kind: verified.body.withdrawn ? 'withdrawn' : 'active',
          wire,
          expires: verified.body.expires
        };
        const rows = [...state.rows];
        if (existingIndex === -1) rows.push(row);
        else rows[existingIndex] = row;
        return {rows, value: {applied: true, reason: row.kind, revision: state.revision + 1}};
      }, authorize);
    },

    async read(rootPeerId) {
      assertFingerprint(rootPeerId, 'root-peer-id');
      return commit(async (state, now) => {
        const row = state.rows.find((candidate) => candidate.rootPeerId === rootPeerId);
        if (!row || row.kind !== 'active' || row.expires <= now) return {rows: state.rows, value: null};
        const verified = await verifyProfileWire(row.wire, {networkId, rootPeerId, nowMs: now, allowExpired: false});
        requireConsent(allow);
        return {rows: state.rows, value: verified.body};
      });
    },

    async remove(rootPeerId) {
      assertFingerprint(rootPeerId, 'root-peer-id');
      return commit(async (state) => {
        const index = state.rows.findIndex((row) => row.rootPeerId === rootPeerId);
        if (index === -1) throw new Error('profile-root-unknown');
        const old = state.rows[index];
        if (old.kind === 'removed') return {rows: state.rows, value: {applied: false, reason: 'already-removed'}};
        const rows = [...state.rows];
        rows[index] = {rootPeerId, sequence: old.sequence, digest: old.digest, kind: 'removed'};
        return {rows, value: {applied: true, reason: 'removed'}};
      });
    },

    async close() {
      if (closed) return;
      closed = true;
      db.close();
    }
  });
}

export const PROFILE_STORE_LIMITS = Object.freeze({MAX_ROWS, MAX_WIRE_BYTES, MAX_SCOPE_WIRE_BYTES});
