export const SOCIAL_SCHEMA_VERSION = 1;
export const DEFAULT_QUOTA_BYTES = 65536;
export const MAX_STORED_MESSAGES = 128;

const utf8 = new TextEncoder();

function check(ok, msg) {
  if (!ok) throw new Error(msg);
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function emptyState() {
  return {
    version: SOCIAL_SCHEMA_VERSION,
    ownProfile: null,
    peerProfiles: {},
    messages: [],
    blocklist: [],
    dedupIds: []
  };
}

function stateByteSize(state) {
  return utf8.encode(JSON.stringify(state)).byteLength;
}

/**
 * Local bounded social & message store with versioned schema, explicit user consent,
 * strict byte quota enforcement, and user-controlled per-message/peer/full deletion (`STO-001`).
 */
export class MemorySocialStore {
  #quotaBytes;
  #consent;
  #state = emptyState();

  constructor({quotaBytes = DEFAULT_QUOTA_BYTES, consent = true} = {}) {
    if (!Number.isSafeInteger(quotaBytes) || quotaBytes < 1024 || quotaBytes > 4194304) {
      throw new RangeError('quotaBytes out of bounds [1024, 4194304]');
    }
    this.#quotaBytes = quotaBytes;
    this.#consent = Boolean(consent);
  }

  setConsent(consent) {
    this.#consent = Boolean(consent);
  }

  #assertConsent() {
    if (this.#consent !== true) {
      throw new Error('storage-consent-required');
    }
  }

  #commit(nextState) {
    this.#assertConsent();
    if (nextState.messages.length > MAX_STORED_MESSAGES) {
      throw new RangeError('storage-message-limit-exceeded');
    }
    const bytes = stateByteSize(nextState);
    if (bytes > this.#quotaBytes) {
      throw new RangeError(`storage-quota-exceeded (${bytes} > ${this.#quotaBytes})`);
    }
    this.#state = nextState;
    return bytes;
  }

  restoreSnapshot(raw) {
    if (!raw || raw.version !== SOCIAL_SCHEMA_VERSION) {
      throw new Error('Invalid social storage schema version');
    }
    const bytes = stateByteSize(raw);
    if (bytes > this.#quotaBytes) {
      throw new RangeError('storage-quota-exceeded');
    }
    this.#state = cloneJson(raw);
  }

  exportSnapshot() {
    return cloneJson(this.#state);
  }

  saveOwnProfile(profile) {
    const next = cloneJson(this.#state);
    next.ownProfile = cloneJson(profile);
    this.#commit(next);
    return this.getOwnProfile();
  }

  getOwnProfile() {
    return this.#state.ownProfile ? cloneJson(this.#state.ownProfile) : null;
  }

  savePeerProfile(profile) {
    const peerId = profile?.body?.peerId;
    check(typeof peerId === 'string' && peerId.length > 0, 'Profile body.peerId required');
    const next = cloneJson(this.#state);
    next.peerProfiles[peerId] = cloneJson(profile);
    this.#commit(next);
    return cloneJson(profile);
  }

  getPeerProfile(peerId) {
    const found = this.#state.peerProfiles[peerId];
    return found ? cloneJson(found) : null;
  }

  saveMessage(record) {
    check(record && typeof record.msgId === 'string' && typeof record.senderPeerId === 'string', 'Valid message record required');
    const next = cloneJson(this.#state);
    const key = `${record.senderPeerId}:${record.msgId}`;
    if (next.dedupIds.includes(key)) {
      throw new Error(`duplicate-message: ${key}`);
    }
    next.messages.push(cloneJson(record));
    next.dedupIds.push(key);
    this.#commit(next);
    return cloneJson(record);
  }

  getMessage(msgId) {
    const m = this.#state.messages.find((item) => item.msgId === msgId);
    return m ? cloneJson(m) : null;
  }

  listMessages() {
    return cloneJson(this.#state.messages);
  }

  deleteMessage(msgId) {
    const next = cloneJson(this.#state);
    const before = next.messages.length;
    next.messages = next.messages.filter((m) => m.msgId !== msgId);
    if (next.messages.length === before) return false;
    this.#state = next;
    return true;
  }

  deletePeerData(peerId) {
    const next = cloneJson(this.#state);
    delete next.peerProfiles[peerId];
    next.messages = next.messages.filter(
      (m) => m.senderPeerId !== peerId && m.recipientPeerId !== peerId
    );
    this.#state = next;
    return true;
  }

  saveBlocklist(entries) {
    check(Array.isArray(entries), 'Blocklist entries array required');
    const next = cloneJson(this.#state);
    next.blocklist = cloneJson(entries);
    this.#commit(next);
    return this.getBlocklist();
  }

  getBlocklist() {
    return cloneJson(this.#state.blocklist);
  }

  wipeAll() {
    this.#state = emptyState();
  }

  stats() {
    return {
      version: SOCIAL_SCHEMA_VERSION,
      usedBytes: stateByteSize(this.#state),
      quotaBytes: this.#quotaBytes,
      consent: this.#consent,
      peerProfileCount: Object.keys(this.#state.peerProfiles).length,
      messageCount: this.#state.messages.length,
      blocklistCount: this.#state.blocklist.length
    };
  }
}

const IDB_STORE = 'social';

function runTx(db, mode, action) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, mode);
    let req;
    tx.oncomplete = () => resolve(req?.result);
    tx.onabort = () => reject(tx.error ?? new Error('Social IndexedDB transaction aborted'));
    tx.onerror = () => reject(tx.error ?? new Error('Social IndexedDB transaction error'));
    try {
      req = action(tx.objectStore(IDB_STORE));
    } catch (err) {
      tx.abort();
      reject(err);
    }
  });
}

/**
 * Open an origin-local IndexedDB social store persisting quota-bounded state across browser reloads (`STO-001`).
 */
export async function openSocialStore({
  dbName = 'synapse-social-v1',
  scope = 'default',
  quotaBytes = DEFAULT_QUOTA_BYTES,
  consent = true,
  factory = globalThis.indexedDB
} = {}) {
  check(factory && typeof factory.open === 'function', 'IndexedDB unavailable');
  check(typeof dbName === 'string' && typeof scope === 'string', 'Invalid dbName or scope');

  const db = await new Promise((resolve, reject) => {
    const req = factory.open(dbName, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(IDB_STORE)) {
        req.result.createObjectStore(IDB_STORE);
      }
    };
    req.onerror = () => reject(req.error ?? new Error('Failed opening social IndexedDB'));
    req.onblocked = () => reject(new Error('Social IndexedDB blocked'));
    req.onsuccess = () => {
      const opened = req.result;
      opened.onversionchange = () => opened.close();
      resolve(opened);
    };
  });

  const mem = new MemorySocialStore({quotaBytes, consent});
  const key = `state:${scope}`;
  const loaded = await runTx(db, 'readonly', (s) => s.get(key));
  if (loaded) {
    mem.restoreSnapshot(loaded);
  }

  async function flush() {
    await runTx(db, 'readwrite', (s) => s.put(mem.exportSnapshot(), key));
  }

  return {
    setConsent: (c) => mem.setConsent(c),
    async reload() {
      const fresh = await runTx(db, 'readonly', (s) => s.get(key));
      if (fresh) {
        mem.restoreSnapshot(fresh);
      } else {
        mem.wipeAll();
      }
      return mem.exportSnapshot();
    },
    async saveOwnProfile(profile) {
      const out = mem.saveOwnProfile(profile);
      await flush();
      return out;
    },
    getOwnProfile: () => mem.getOwnProfile(),
    async savePeerProfile(profile) {
      const out = mem.savePeerProfile(profile);
      await flush();
      return out;
    },
    getPeerProfile: (peerId) => mem.getPeerProfile(peerId),
    async saveMessage(record) {
      const out = mem.saveMessage(record);
      await flush();
      return out;
    },
    getMessage: (msgId) => mem.getMessage(msgId),
    listMessages: () => mem.listMessages(),
    async deleteMessage(msgId) {
      const removed = mem.deleteMessage(msgId);
      if (removed) await flush();
      return removed;
    },
    async deletePeerData(peerId) {
      mem.deletePeerData(peerId);
      await flush();
      return true;
    },
    async saveBlocklist(entries) {
      const out = mem.saveBlocklist(entries);
      await flush();
      return out;
    },
    getBlocklist: () => mem.getBlocklist(),
    async wipeAll() {
      mem.wipeAll();
      await runTx(db, 'readwrite', (s) => s.delete(key));
    },
    stats: () => mem.stats(),
    close() {
      db.close();
    }
  };
}
