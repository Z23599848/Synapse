// Durable acceptor state storage for Synapse Paxos consensus.
// Pure ESM, zero dependencies.
import {
  assertValidBallot,
  canonicalValueJson,
  cloneCanonicalValue,
  compareBallot
} from './ballot.mjs';
import {MAX_SLOTS, MAX_VALUE_BYTES} from './wire.mjs';

const utf8 = new TextEncoder();
const MAX_SNAPSHOT_BYTES = MAX_SLOTS * (MAX_VALUE_BYTES + 512) + 2048;

function assertExactKeys(value, expected, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`Invalid ${label}`);
  }
  const keys = Object.keys(value);
  if (keys.length !== expected.length || expected.some((key) => !Object.hasOwn(value, key))) {
    throw new TypeError(`Invalid ${label} fields`);
  }
}

function normalizeSlotState(state, label = 'slot state') {
  assertExactKeys(state, ['promisedBallot', 'acceptedBallot', 'acceptedValue', 'hasAccepted'], label);
  if (typeof state.hasAccepted !== 'boolean') {
    throw new TypeError(`Invalid ${label} hasAccepted`);
  }
  const promisedBallot = state.promisedBallot === null
    ? null
    : assertValidBallot(state.promisedBallot, `${label}.promisedBallot`);
  const acceptedBallot = state.acceptedBallot === null
    ? null
    : assertValidBallot(state.acceptedBallot, `${label}.acceptedBallot`);

  if (!state.hasAccepted) {
    if (acceptedBallot !== null || state.acceptedValue !== null) {
      throw new TypeError(`Invalid unaccepted ${label}`);
    }
    return {promisedBallot, acceptedBallot: null, acceptedValue: null, hasAccepted: false};
  }

  if (!promisedBallot || !acceptedBallot || compareBallot(acceptedBallot, promisedBallot) > 0) {
    throw new TypeError(`Invalid accepted ${label} ballots`);
  }
  const acceptedValue = cloneCanonicalValue(state.acceptedValue);
  if (utf8.encode(canonicalValueJson(acceptedValue)).byteLength > MAX_VALUE_BYTES) {
    throw new RangeError(`Accepted ${label} value exceeds MAX_VALUE_BYTES`);
  }
  return {promisedBallot, acceptedBallot, acceptedValue, hasAccepted: true};
}

function cloneSlotState(state) {
  if (!state) {
    return {promisedBallot: null, acceptedBallot: null, acceptedValue: null, hasAccepted: false};
  }
  return normalizeSlotState(state);
}

export function createMemoryAcceptorStore({maxSlots = MAX_SLOTS} = {}) {
  if (!Number.isSafeInteger(maxSlots) || maxSlots < 1 || maxSlots > MAX_SLOTS) {
    throw new RangeError('Invalid maxSlots');
  }
  let slots = new Map();
  let leaderPromise = {ballot: null, fromSlot: 0};

  function assertSlotBounds(slot) {
    if (!Number.isSafeInteger(slot) || slot < 0 || slot >= maxSlots) {
      throw new RangeError('Slot out of bounds');
    }
  }

  return {
    maxSlots,
    getSlot(slot) {
      assertSlotBounds(slot);
      return cloneSlotState(slots.get(slot));
    },
    setSlot(slot, nextState) {
      assertSlotBounds(slot);
      slots.set(slot, normalizeSlotState(nextState));
    },
    getLeaderPromise() {
      return {
        ballot: leaderPromise.ballot ? {...leaderPromise.ballot} : null,
        fromSlot: leaderPromise.fromSlot
      };
    },
    setLeaderPromise(ballot, fromSlot = 0) {
      assertSlotBounds(fromSlot);
      const b = assertValidBallot(ballot, 'leaderPromise');
      leaderPromise = {ballot: b, fromSlot};
    },
    effectivePromisedBallot(slot) {
      assertSlotBounds(slot);
      const s = slots.get(slot)?.promisedBallot ?? null;
      const lp = leaderPromise.ballot && slot >= leaderPromise.fromSlot ? leaderPromise.ballot : null;
      return compareBallot(s, lp) >= 0 ? (s ? {...s} : null) : {...lp};
    },
    highestPromisedFrom(fromSlot = 0) {
      assertSlotBounds(fromSlot);
      let highest = leaderPromise.ballot ? {...leaderPromise.ballot} : null;
      for (const [slot, st] of slots) {
        if (slot >= fromSlot && compareBallot(st.promisedBallot, highest) > 0) {
          highest = {...st.promisedBallot};
        }
      }
      return highest;
    },
    acceptedEntriesFrom(fromSlot = 0) {
      assertSlotBounds(fromSlot);
      const out = [];
      for (const [slot, st] of slots) {
        if (slot >= fromSlot && st.hasAccepted) {
          out.push({
            slot,
            acceptedBallot: {...st.acceptedBallot},
            acceptedValue: cloneCanonicalValue(st.acceptedValue)
          });
        }
      }
      out.sort((a, b) => a.slot - b.slot);
      return out;
    },
    getAllSlots() {
      const out = new Map();
      for (const [slot, st] of slots) {
        out.set(slot, cloneSlotState(st));
      }
      return out;
    },
    snapshot() {
      const entries = [];
      for (const [slot, st] of slots) {
        entries.push([slot, cloneSlotState(st)]);
      }
      return JSON.stringify({
        maxSlots,
        leaderPromise: {
          ballot: leaderPromise.ballot ? {...leaderPromise.ballot} : null,
          fromSlot: leaderPromise.fromSlot
        },
        slots: entries
      });
    },
    restore(serialized) {
      if (typeof serialized !== 'string' || utf8.encode(serialized).byteLength > MAX_SNAPSHOT_BYTES) {
        throw new RangeError('Invalid or oversized acceptor store snapshot');
      }
      const data = JSON.parse(serialized);
      assertExactKeys(data, ['maxSlots', 'leaderPromise', 'slots'], 'acceptor store snapshot');
      if (!data || data.maxSlots !== maxSlots || !Array.isArray(data.slots)) {
        throw new TypeError('Invalid acceptor store snapshot');
      }
      if (data.slots.length > maxSlots) {
        throw new RangeError('Too many acceptor store slots');
      }
      const nextSlots = new Map();
      for (const entry of data.slots) {
        if (!Array.isArray(entry) || entry.length !== 2) {
          throw new TypeError('Invalid acceptor store slot entry');
        }
        const [slot, st] = entry;
        assertSlotBounds(slot);
        if (nextSlots.has(slot)) {
          throw new TypeError('Duplicate acceptor store slot');
        }
        nextSlots.set(slot, normalizeSlotState(st, 'snapshot slot state'));
      }
      const lp = data.leaderPromise;
      assertExactKeys(lp, ['ballot', 'fromSlot'], 'leader promise');
      const ballot = lp.ballot === null ? null : assertValidBallot(lp.ballot, 'leaderPromise');
      assertSlotBounds(lp.fromSlot);
      if (!ballot && lp.fromSlot !== 0) {
        throw new TypeError('Invalid empty leader promise');
      }
      const nextLeaderPromise = {ballot, fromSlot: lp.fromSlot};

      // Commit only after every snapshot field has passed validation.
      leaderPromise = nextLeaderPromise;
      slots = nextSlots;
    }
  };
}

// Optional browser-side IndexedDB persistence bridge for acceptor durability across reloads.
export async function createIndexedDBAcceptorStore({
  dbName = 'synapse-paxos-v1',
  scope,
  factory = globalThis.indexedDB,
  maxSlots = MAX_SLOTS
} = {}) {
  if (typeof scope !== 'string' || !/^[A-Za-z0-9._:-]{1,96}$/.test(scope)) {
    throw new TypeError('Valid scope required for IndexedDB acceptor store');
  }
  if (!factory || typeof factory.open !== 'function') {
    throw new Error('IndexedDB unavailable');
  }
  const STORE = 'paxos_state';
  const db = await new Promise((resolve, reject) => {
    const req = factory.open(dbName, 1);
    req.onupgradeneeded = () => {
      const target = req.result;
      if (!target.objectStoreNames.contains(STORE)) {
        target.createObjectStore(STORE);
      }
    };
    req.onerror = () => reject(req.error ?? new Error('Failed to open Paxos IndexedDB'));
    req.onsuccess = () => resolve(req.result);
  });

  function txPut(key, val) {
    return new Promise((resolve, reject) => {
      let tx;
      try {
        tx = db.transaction(STORE, 'readwrite', {durability: 'strict'});
      } catch {
        tx = db.transaction(STORE, 'readwrite');
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB write aborted'));
      tx.objectStore(STORE).put(val, key);
    });
  }

  function txGet(key) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB read failed'));
    });
  }

  const snapKey = `${scope}:snapshot`;
  return {
    async loadInto(memStore = createMemoryAcceptorStore({maxSlots})) {
      const snap = await txGet(snapKey);
      if (typeof snap === 'string') {
        memStore.restore(snap);
      }
      return memStore;
    },
    async persistFrom(memStore) {
      await txPut(snapKey, memStore.snapshot());
    },
    close() {
      db.close();
    }
  };
}
