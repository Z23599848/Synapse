// Basic (Single-Decree) Paxos and Multi-Paxos replicated ordered log.
// Pure ESM, zero external dependencies. Crash-fault tolerant (CFT) within closed pinned membership.
import {
  assertValidBallot,
  assertValidPeerId,
  ballotKey,
  canonicalValueJson,
  cloneCanonicalValue,
  compareBallot,
  isNoOp,
  nextBallot,
  NO_OP,
  valuesEqual
} from './ballot.mjs';
import {createMemoryAcceptorStore} from './storage.mjs';
import {
  decodePaxosFrame,
  encodePaxosFrame,
  MAX_PROMISE_ENTRIES,
  MAX_SLOTS,
  PAXOS_PROTOCOL_VERSION
} from './wire.mjs';

export function quorumSize(memberCount) {
  if (!Number.isSafeInteger(memberCount) || memberCount < 1) {
    throw new RangeError('memberCount must be a positive integer');
  }
  return Math.floor(memberCount / 2) + 1;
}

function validateClusterConfig({clusterId, nodeId, members, send, consent}) {
  if (consent !== true) {
    throw new Error('Explicit local consent required for Paxos consensus');
  }
  if (typeof clusterId !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(clusterId)) {
    throw new TypeError('Invalid clusterId');
  }
  assertValidPeerId(nodeId, 'nodeId');
  if (!Array.isArray(members) || members.length === 0) {
    throw new TypeError('Non-empty members array required');
  }
  const unique = new Set();
  for (const m of members) {
    assertValidPeerId(m, 'member');
    if (unique.has(m)) throw new TypeError(`Duplicate member: ${m}`);
    unique.add(m);
  }
  if (!unique.has(nodeId)) {
    throw new TypeError('nodeId must be a member of the cluster');
  }
  if (typeof send !== 'function') {
    throw new TypeError('send(targetId, wire) function required');
  }
  return {allowedPeers: unique, members: [...members]};
}

function backoffDelayMs(attempt, roundTimeoutMs, nodeId) {
  let hash = 0;
  for (let i = 0; i < nodeId.length; i++) {
    hash = (hash * 31 + nodeId.charCodeAt(i)) >>> 0;
  }
  const jitter = hash % 13;
  return Math.min(roundTimeoutMs, 10 + attempt * 15 + jitter);
}

export class BasicPaxosNode {
  constructor({
    clusterId,
    nodeId,
    members,
    send,
    store = createMemoryAcceptorStore(),
    slot = 0,
    consent = true,
    maxRetries = 8,
    roundTimeoutMs = 400,
    onDecide = null,
    onPersist = null
  } = {}) {
    const {allowedPeers, members: memberList} = validateClusterConfig({
      clusterId,
      nodeId,
      members,
      send,
      consent
    });
    if (!Number.isSafeInteger(slot) || slot < 0 || slot >= MAX_SLOTS) {
      throw new RangeError('Invalid slot');
    }
    if (!Number.isSafeInteger(maxRetries) || maxRetries < 1 || maxRetries > 64) {
      throw new RangeError('Invalid maxRetries');
    }
    if (!Number.isSafeInteger(roundTimeoutMs) || roundTimeoutMs < 10 || roundTimeoutMs > 30000) {
      throw new RangeError('Invalid roundTimeoutMs');
    }

    this.clusterId = clusterId;
    this.nodeId = nodeId;
    this.members = memberList;
    this.allowedPeers = allowedPeers;
    this.quorum = quorumSize(memberList.length);
    this.send = send;
    this.store = store;
    this.slot = slot;
    this.maxRetries = maxRetries;
    this.roundTimeoutMs = roundTimeoutMs;
    this.onDecide = onDecide;
    this.onPersist = onPersist;

    this.highestBallotSeen = store.effectivePromisedBallot(slot);
    this.activeRound = null;
    this.learnerVotes = new Map(); // `${ballotKey}|${valueJson}` -> {ballot, value, voters: Set}
    this.decided = null;
    this._decideWaiters = [];
    this._stats = {
      prepareSent: 0,
      acceptSent: 0,
      nacksReceived: 0,
      framesRejected: 0
    };
  }

  _emit(targetId, payload) {
    const wire = encodePaxosFrame({
      v: PAXOS_PROTOCOL_VERSION,
      clusterId: this.clusterId,
      from: this.nodeId,
      ...payload
    });
    this.send(targetId, wire);
  }

  _broadcast(payload) {
    const wire = encodePaxosFrame({
      v: PAXOS_PROTOCOL_VERSION,
      clusterId: this.clusterId,
      from: this.nodeId,
      ...payload
    });
    for (const m of this.members) {
      this.send(m, wire);
    }
  }

  _observeBallot(ballot) {
    if (compareBallot(ballot, this.highestBallotSeen) > 0) {
      this.highestBallotSeen = {...ballot};
    }
  }

  startPrepare(candidateValue, explicitBallot = null) {
    if (this.decided) {
      return {alreadyDecided: true, decision: {...this.decided, value: cloneCanonicalValue(this.decided.value)}};
    }
    const cleanCandidate = cloneCanonicalValue(candidateValue);
    const ballot = explicitBallot
      ? assertValidBallot(explicitBallot)
      : nextBallot(this.highestBallotSeen, this.nodeId);
    this._observeBallot(ballot);
    this.activeRound = {
      ballot,
      ballotStr: ballotKey(ballot),
      candidateValue: cleanCandidate,
      promises: new Map(),
      nacks: new Set(),
      phase2Sent: false,
      chosenValue: null,
      onRoundDone: null
    };
    this._stats.prepareSent++;
    this._broadcast({
      type: 'PREPARE',
      slot: this.slot,
      ballot,
      multi: false
    });
    return {alreadyDecided: false, ballot};
  }

  _recordDecision(ballot, value) {
    const cleanValue = cloneCanonicalValue(value);
    if (this.decided) {
      if (!valuesEqual(this.decided.value, cleanValue)) {
        throw new Error(
          `Paxos safety violation on slot ${this.slot}: decided ${canonicalValueJson(this.decided.value)} vs ${canonicalValueJson(cleanValue)}`
        );
      }
      return false;
    }
    this.decided = {
      slot: this.slot,
      ballot: {...ballot},
      value: cleanValue
    };
    if (this.activeRound?.onRoundDone) {
      const done = this.activeRound.onRoundDone;
      this.activeRound.onRoundDone = null;
      done({ok: true, decided: true, decision: this.decided});
    }
    while (this._decideWaiters.length > 0) {
      this._decideWaiters.shift()(this.decided);
    }
    if (typeof this.onDecide === 'function') {
      this.onDecide({...this.decided, value: cloneCanonicalValue(cleanValue)});
    }
    return true;
  }

  receive(rawOrFrame) {
    let msg;
    try {
      const raw = typeof rawOrFrame === 'string' ? rawOrFrame : encodePaxosFrame(rawOrFrame);
      msg = decodePaxosFrame(raw, {clusterId: this.clusterId, allowedPeers: this.allowedPeers});
    } catch (err) {
      this._stats.framesRejected++;
      return {ok: false, error: err.message};
    }

    if (msg.type === 'SYNC_REQUEST') {
      if (this.decided && msg.fromSlot <= this.slot) {
        this._emit(msg.from, {
          type: 'DECIDE',
          slot: this.slot,
          ballot: this.decided.ballot,
          value: this.decided.value
        });
      }
      return {ok: true, handled: 'SYNC_REQUEST'};
    }

    if (msg.slot !== this.slot) {
      this._stats.framesRejected++;
      return {ok: false, error: 'Slot mismatch'};
    }

    switch (msg.type) {
      case 'PREPARE': {
        if (msg.multi) {
          this._stats.framesRejected++;
          return {ok: false, error: 'BasicPaxosNode does not handle multi-prepare'};
        }
        this._observeBallot(msg.ballot);
        const eff = this.store.effectivePromisedBallot(this.slot);
        if (compareBallot(msg.ballot, eff) > 0) {
          const cur = this.store.getSlot(this.slot);
          const nextState = {
            ...cur,
            promisedBallot: msg.ballot
          };
          this.store.setSlot(this.slot, nextState);
          this.onPersist?.(this.store);
          this._emit(msg.from, {
            type: 'PROMISE',
            slot: this.slot,
            ballot: msg.ballot,
            acceptedBallot: nextState.hasAccepted ? nextState.acceptedBallot : null,
            acceptedValue: nextState.hasAccepted ? nextState.acceptedValue : null,
            multi: false,
            entries: []
          });
          return {ok: true, handled: 'PREPARE', promised: true};
        }
        this._emit(msg.from, {
          type: 'NACK',
          slot: this.slot,
          ballot: msg.ballot,
          highestBallot: eff
        });
        return {ok: true, handled: 'PREPARE', promised: false};
      }

      case 'ACCEPT': {
        this._observeBallot(msg.ballot);
        const eff = this.store.effectivePromisedBallot(this.slot);
        if (compareBallot(msg.ballot, eff) >= 0) {
          const nextState = {
            promisedBallot: msg.ballot,
            acceptedBallot: msg.ballot,
            acceptedValue: msg.value,
            hasAccepted: true
          };
          this.store.setSlot(this.slot, nextState);
          this.onPersist?.(this.store);
          this._broadcast({
            type: 'ACCEPTED',
            slot: this.slot,
            ballot: msg.ballot,
            value: msg.value
          });
          return {ok: true, handled: 'ACCEPT', accepted: true};
        }
        this._emit(msg.from, {
          type: 'NACK',
          slot: this.slot,
          ballot: msg.ballot,
          highestBallot: eff
        });
        return {ok: true, handled: 'ACCEPT', accepted: false};
      }

      case 'PROMISE': {
        const round = this.activeRound;
        if (!round || ballotKey(msg.ballot) !== round.ballotStr) {
          return {ok: true, handled: 'PROMISE', stale: true};
        }
        if (!round.promises.has(msg.from)) {
          round.promises.set(msg.from, {
            acceptedBallot: msg.acceptedBallot,
            acceptedValue: msg.acceptedValue
          });
        }
        if (!round.phase2Sent && round.promises.size >= this.quorum) {
          let highestAccepted = null;
          let chosenValue = round.candidateValue;
          for (const p of round.promises.values()) {
            if (p.acceptedBallot && compareBallot(p.acceptedBallot, highestAccepted) > 0) {
              highestAccepted = p.acceptedBallot;
              chosenValue = p.acceptedValue;
            }
          }
          round.phase2Sent = true;
          round.chosenValue = chosenValue;
          this._stats.acceptSent++;
          this._broadcast({
            type: 'ACCEPT',
            slot: this.slot,
            ballot: round.ballot,
            value: chosenValue
          });
        }
        return {ok: true, handled: 'PROMISE'};
      }

      case 'NACK': {
        this._observeBallot(msg.highestBallot);
        const round = this.activeRound;
        if (!round || ballotKey(msg.ballot) !== round.ballotStr) {
          return {ok: true, handled: 'NACK', stale: true};
        }
        if (!round.nacks.has(msg.from)) {
          round.nacks.add(msg.from);
          this._stats.nacksReceived++;
        }
        const maxPossibleNacksToFail = this.members.length - this.quorum + 1;
        if (round.nacks.size >= maxPossibleNacksToFail && round.onRoundDone) {
          const done = round.onRoundDone;
          round.onRoundDone = null;
          done({ok: false, reason: 'preempted', highestBallot: msg.highestBallot});
        }
        return {ok: true, handled: 'NACK'};
      }

      case 'ACCEPTED': {
        this._observeBallot(msg.ballot);
        const key = `${ballotKey(msg.ballot)}|${canonicalValueJson(msg.value)}`;
        let entry = this.learnerVotes.get(key);
        if (!entry) {
          entry = {ballot: msg.ballot, value: msg.value, voters: new Set()};
          this.learnerVotes.set(key, entry);
        }
        entry.voters.add(msg.from);
        if (entry.voters.size >= this.quorum) {
          const newlyDecided = this._recordDecision(entry.ballot, entry.value);
          if (newlyDecided) {
            this._broadcast({
              type: 'DECIDE',
              slot: this.slot,
              ballot: entry.ballot,
              value: entry.value
            });
          }
        }
        return {ok: true, handled: 'ACCEPTED'};
      }

      case 'DECIDE': {
        this._observeBallot(msg.ballot);
        this._recordDecision(msg.ballot, msg.value);
        return {ok: true, handled: 'DECIDE'};
      }
    }
  }

  async propose(candidateValue, {signal} = {}) {
    if (signal?.aborted) throw new Error('Proposal aborted');
    if (this.decided) {
      return {
        decided: true,
        slot: this.slot,
        ballot: {...this.decided.ballot},
        value: cloneCanonicalValue(this.decided.value),
        adopted: !valuesEqual(candidateValue, this.decided.value)
      };
    }

    for (let attempt = 0; attempt < this.maxRetries; attempt++) {
      if (signal?.aborted) throw new Error('Proposal aborted');
      if (this.decided) {
        return {
          decided: true,
          slot: this.slot,
          ballot: {...this.decided.ballot},
          value: cloneCanonicalValue(this.decided.value),
          adopted: !valuesEqual(candidateValue, this.decided.value)
        };
      }

      const roundResult = await new Promise((resolve) => {
        let timer;
        const onAbort = () => {
          clearTimeout(timer);
          if (this.activeRound) this.activeRound.onRoundDone = null;
          resolve({ok: false, reason: 'aborted'});
        };
        const prep = this.startPrepare(candidateValue);
        if (prep.alreadyDecided) {
          resolve({ok: true, decided: true, decision: prep.decision});
          return;
        }
        timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort);
          if (this.activeRound) this.activeRound.onRoundDone = null;
          resolve({ok: false, reason: 'timeout'});
        }, this.roundTimeoutMs);
        signal?.addEventListener('abort', onAbort, {once: true});
        this.activeRound.onRoundDone = (res) => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          resolve(res);
        };
      });

      if (roundResult.ok && roundResult.decided) {
        const d = roundResult.decision;
        return {
          decided: true,
          slot: this.slot,
          ballot: {...d.ballot},
          value: cloneCanonicalValue(d.value),
          adopted: !valuesEqual(candidateValue, d.value)
        };
      }
      if (roundResult.reason === 'aborted') {
        throw new Error('Proposal aborted');
      }
      if (attempt + 1 < this.maxRetries) {
        const delay = backoffDelayMs(attempt, this.roundTimeoutMs, this.nodeId);
        await new Promise((r) => setTimeout(r, delay));
      }
    }
    throw new Error(`Paxos consensus failed after ${this.maxRetries} attempts (no quorum)`);
  }

  stats() {
    return {
      nodeId: this.nodeId,
      slot: this.slot,
      decided: this.decided !== null,
      ...this._stats
    };
  }
}

export class MultiPaxosNode {
  constructor({
    clusterId,
    nodeId,
    members,
    send,
    store = createMemoryAcceptorStore(),
    consent = true,
    maxSlots = MAX_SLOTS,
    maxRetries = 8,
    roundTimeoutMs = 400,
    onCommit = null,
    onPersist = null
  } = {}) {
    const {allowedPeers, members: memberList} = validateClusterConfig({
      clusterId,
      nodeId,
      members,
      send,
      consent
    });
    if (!Number.isSafeInteger(maxSlots) || maxSlots < 1 || maxSlots > MAX_SLOTS) {
      throw new RangeError('Invalid maxSlots');
    }
    if (!Number.isSafeInteger(maxRetries) || maxRetries < 1 || maxRetries > 64) {
      throw new RangeError('Invalid maxRetries');
    }
    if (!Number.isSafeInteger(roundTimeoutMs) || roundTimeoutMs < 10 || roundTimeoutMs > 30000) {
      throw new RangeError('Invalid roundTimeoutMs');
    }

    this.clusterId = clusterId;
    this.nodeId = nodeId;
    this.members = memberList;
    this.allowedPeers = allowedPeers;
    this.quorum = quorumSize(memberList.length);
    this.send = send;
    this.store = store;
    this.maxSlots = maxSlots;
    this.maxRetries = maxRetries;
    this.roundTimeoutMs = roundTimeoutMs;
    this.onCommit = onCommit;
    this.onPersist = onPersist;

    this.highestBallotSeen = store.highestPromisedFrom(0);
    this.leaderBallot = null;
    this.nextSlot = 0;

    this.activeElection = null;
    this.pendingSlotAccepts = new Map(); // slot -> {ballotStr, value, votersNack: Set, onSlotDone}
    this.learnerVotes = new Map(); // slot -> Map(`${ballotKey}|${valueJson}`, {ballot, value, voters})
    this.committed = new Map(); // slot -> {slot, ballot, value, isNoOp}
    this._stats = {
      prepareSent: 0,
      acceptSent: 0,
      nacksReceived: 0,
      framesRejected: 0
    };
  }

  _emit(targetId, payload) {
    const wire = encodePaxosFrame({
      v: PAXOS_PROTOCOL_VERSION,
      clusterId: this.clusterId,
      from: this.nodeId,
      ...payload
    });
    this.send(targetId, wire);
  }

  _broadcast(payload) {
    const wire = encodePaxosFrame({
      v: PAXOS_PROTOCOL_VERSION,
      clusterId: this.clusterId,
      from: this.nodeId,
      ...payload
    });
    for (const m of this.members) {
      this.send(m, wire);
    }
  }

  _observeBallot(ballot) {
    if (compareBallot(ballot, this.highestBallotSeen) > 0) {
      this.highestBallotSeen = {...ballot};
    }
  }

  committedWatermark() {
    let s = 0;
    while (this.committed.has(s)) s++;
    return s;
  }

  committedLog({includeNoOp = false} = {}) {
    const watermark = this.committedWatermark();
    const out = [];
    for (let s = 0; s < watermark; s++) {
      const entry = this.committed.get(s);
      if (!includeNoOp && entry.isNoOp) continue;
      out.push({
        slot: entry.slot,
        ballot: {...entry.ballot},
        value: cloneCanonicalValue(entry.value),
        isNoOp: entry.isNoOp
      });
    }
    return out;
  }

  _recordCommit(slot, ballot, value) {
    const cleanValue = cloneCanonicalValue(value);
    const existing = this.committed.get(slot);
    if (existing) {
      if (!valuesEqual(existing.value, cleanValue)) {
        throw new Error(
          `Multi-Paxos safety violation on slot ${slot}: ${canonicalValueJson(existing.value)} vs ${canonicalValueJson(cleanValue)}`
        );
      }
      return false;
    }
    const record = {
      slot,
      ballot: {...ballot},
      value: cleanValue,
      isNoOp: isNoOp(cleanValue)
    };
    this.committed.set(slot, record);
    if (slot >= this.nextSlot) {
      this.nextSlot = slot + 1;
    }
    const pending = this.pendingSlotAccepts.get(slot);
    if (pending && pending.onSlotDone) {
      const done = pending.onSlotDone;
      pending.onSlotDone = null;
      this.pendingSlotAccepts.delete(slot);
      done({ok: true, committed: record});
    }
    if (typeof this.onCommit === 'function') {
      this.onCommit({
        slot: record.slot,
        ballot: {...record.ballot},
        value: cloneCanonicalValue(cleanValue),
        isNoOp: record.isNoOp
      });
    }
    return true;
  }

  startLeaderElection({fromSlot = this.committedWatermark(), explicitBallot = null} = {}) {
    if (!Number.isSafeInteger(fromSlot) || fromSlot < 0 || fromSlot >= this.maxSlots) {
      throw new RangeError('Invalid fromSlot');
    }
    const ballot = explicitBallot
      ? assertValidBallot(explicitBallot)
      : nextBallot(this.highestBallotSeen, this.nodeId);
    this._observeBallot(ballot);
    this.leaderBallot = null;
    this.activeElection = {
      ballot,
      ballotStr: ballotKey(ballot),
      fromSlot,
      promises: new Map(),
      nacks: new Set(),
      quorumReached: false,
      recoveryPlan: null,
      onDone: null
    };
    this._stats.prepareSent++;
    this._broadcast({
      type: 'PREPARE',
      slot: fromSlot,
      ballot,
      multi: true
    });
    return ballot;
  }

  startAcceptSlot(slot, ballot, value) {
    if (!Number.isSafeInteger(slot) || slot < 0 || slot >= this.maxSlots) {
      throw new RangeError('Invalid slot');
    }
    const cleanValue = cloneCanonicalValue(value);
    this.pendingSlotAccepts.set(slot, {
      ballot,
      ballotStr: ballotKey(ballot),
      value: cleanValue,
      nacks: new Set(),
      onSlotDone: null
    });
    this._stats.acceptSent++;
    this._broadcast({
      type: 'ACCEPT',
      slot,
      ballot,
      value: cleanValue
    });
  }

  requestSync(fromSlot = this.committedWatermark()) {
    this._broadcast({
      type: 'SYNC_REQUEST',
      fromSlot
    });
  }

  receive(rawOrFrame) {
    let msg;
    try {
      const raw = typeof rawOrFrame === 'string' ? rawOrFrame : encodePaxosFrame(rawOrFrame);
      msg = decodePaxosFrame(raw, {clusterId: this.clusterId, allowedPeers: this.allowedPeers});
    } catch (err) {
      this._stats.framesRejected++;
      return {ok: false, error: err.message};
    }

    switch (msg.type) {
      case 'SYNC_REQUEST': {
        const slots = [...this.committed.keys()].filter((s) => s >= msg.fromSlot).sort((a, b) => a - b);
        for (const s of slots) {
          const entry = this.committed.get(s);
          this._emit(msg.from, {
            type: 'DECIDE',
            slot: s,
            ballot: entry.ballot,
            value: entry.value
          });
        }
        return {ok: true, handled: 'SYNC_REQUEST', sent: slots.length};
      }

      case 'PREPARE': {
        this._observeBallot(msg.ballot);
        if (msg.multi) {
          const highest = this.store.highestPromisedFrom(msg.slot);
          if (compareBallot(msg.ballot, highest) > 0) {
            this.store.setLeaderPromise(msg.ballot, msg.slot);
            this.onPersist?.(this.store);
            const allEntries = this.store.acceptedEntriesFrom(msg.slot);
            if (allEntries.length > MAX_PROMISE_ENTRIES) {
              throw new RangeError('Accepted entries exceed bounded MAX_PROMISE_ENTRIES');
            }
            const entries = allEntries;
            this._emit(msg.from, {
              type: 'PROMISE',
              slot: msg.slot,
              ballot: msg.ballot,
              acceptedBallot: null,
              acceptedValue: null,
              multi: true,
              entries
            });
            return {ok: true, handled: 'PREPARE_MULTI', promised: true};
          }
          this._emit(msg.from, {
            type: 'NACK',
            slot: msg.slot,
            ballot: msg.ballot,
            highestBallot: highest
          });
          return {ok: true, handled: 'PREPARE_MULTI', promised: false};
        }
        const eff = this.store.effectivePromisedBallot(msg.slot);
        if (compareBallot(msg.ballot, eff) > 0) {
          const cur = this.store.getSlot(msg.slot);
          const nextState = {...cur, promisedBallot: msg.ballot};
          this.store.setSlot(msg.slot, nextState);
          this.onPersist?.(this.store);
          this._emit(msg.from, {
            type: 'PROMISE',
            slot: msg.slot,
            ballot: msg.ballot,
            acceptedBallot: nextState.hasAccepted ? nextState.acceptedBallot : null,
            acceptedValue: nextState.hasAccepted ? nextState.acceptedValue : null,
            multi: false,
            entries: []
          });
          return {ok: true, handled: 'PREPARE', promised: true};
        }
        this._emit(msg.from, {
          type: 'NACK',
          slot: msg.slot,
          ballot: msg.ballot,
          highestBallot: eff
        });
        return {ok: true, handled: 'PREPARE', promised: false};
      }

      case 'ACCEPT': {
        this._observeBallot(msg.ballot);
        const eff = this.store.effectivePromisedBallot(msg.slot);
        if (compareBallot(msg.ballot, eff) >= 0) {
          this.store.setSlot(msg.slot, {
            promisedBallot: msg.ballot,
            acceptedBallot: msg.ballot,
            acceptedValue: msg.value,
            hasAccepted: true
          });
          this.onPersist?.(this.store);
          this._broadcast({
            type: 'ACCEPTED',
            slot: msg.slot,
            ballot: msg.ballot,
            value: msg.value
          });
          return {ok: true, handled: 'ACCEPT', accepted: true};
        }
        this._emit(msg.from, {
          type: 'NACK',
          slot: msg.slot,
          ballot: msg.ballot,
          highestBallot: eff
        });
        return {ok: true, handled: 'ACCEPT', accepted: false};
      }

      case 'PROMISE': {
        const el = this.activeElection;
        if (!el || !msg.multi || ballotKey(msg.ballot) !== el.ballotStr) {
          return {ok: true, handled: 'PROMISE', stale: true};
        }
        if (!el.promises.has(msg.from)) {
          el.promises.set(msg.from, msg.entries);
        }
        if (!el.quorumReached && el.promises.size >= this.quorum) {
          el.quorumReached = true;
          const bySlot = new Map();
          let maxAcceptedSlot = el.fromSlot - 1;
          for (const entries of el.promises.values()) {
            for (const item of entries) {
              if (item.slot > maxAcceptedSlot) maxAcceptedSlot = item.slot;
              const prev = bySlot.get(item.slot);
              if (!prev || compareBallot(item.acceptedBallot, prev.acceptedBallot) > 0) {
                bySlot.set(item.slot, {
                  acceptedBallot: item.acceptedBallot,
                  acceptedValue: item.acceptedValue
                });
              }
            }
          }
          const plan = [];
          for (let s = el.fromSlot; s <= maxAcceptedSlot; s++) {
            const best = bySlot.get(s);
            plan.push({
              slot: s,
              value: best ? best.acceptedValue : NO_OP
            });
          }
          el.recoveryPlan = plan;
          this.leaderBallot = el.ballot;
          this.nextSlot = Math.max(this.nextSlot, maxAcceptedSlot + 1);
          if (el.onDone) {
            const done = el.onDone;
            el.onDone = null;
            done({ok: true, ballot: el.ballot, recoveryPlan: plan});
          }
        }
        return {ok: true, handled: 'PROMISE'};
      }

      case 'NACK': {
        this._observeBallot(msg.highestBallot);
        const maxPossibleNacksToFail = this.members.length - this.quorum + 1;
        if (this.leaderBallot && compareBallot(msg.highestBallot, this.leaderBallot) > 0) {
          this.leaderBallot = null;
        }
        const el = this.activeElection;
        if (el && ballotKey(msg.ballot) === el.ballotStr) {
          if (!el.nacks.has(msg.from)) {
            el.nacks.add(msg.from);
            this._stats.nacksReceived++;
          }
          if (el.nacks.size >= maxPossibleNacksToFail && el.onDone) {
            const done = el.onDone;
            el.onDone = null;
            done({ok: false, reason: 'preempted', highestBallot: msg.highestBallot});
          }
        }
        const pending = this.pendingSlotAccepts.get(msg.slot);
        if (pending && ballotKey(msg.ballot) === pending.ballotStr) {
          if (!pending.nacks.has(msg.from)) {
            pending.nacks.add(msg.from);
            this._stats.nacksReceived++;
          }
          if (pending.nacks.size >= maxPossibleNacksToFail && pending.onSlotDone) {
            this.leaderBallot = null;
            const done = pending.onSlotDone;
            pending.onSlotDone = null;
            this.pendingSlotAccepts.delete(msg.slot);
            done({ok: false, reason: 'preempted', highestBallot: msg.highestBallot});
          }
        }
        return {ok: true, handled: 'NACK'};
      }

      case 'ACCEPTED': {
        this._observeBallot(msg.ballot);
        let slotVotes = this.learnerVotes.get(msg.slot);
        if (!slotVotes) {
          slotVotes = new Map();
          this.learnerVotes.set(msg.slot, slotVotes);
        }
        const key = `${ballotKey(msg.ballot)}|${canonicalValueJson(msg.value)}`;
        let entry = slotVotes.get(key);
        if (!entry) {
          entry = {ballot: msg.ballot, value: msg.value, voters: new Set()};
          slotVotes.set(key, entry);
        }
        entry.voters.add(msg.from);
        if (entry.voters.size >= this.quorum) {
          const newly = this._recordCommit(msg.slot, entry.ballot, entry.value);
          if (newly) {
            this._broadcast({
              type: 'DECIDE',
              slot: msg.slot,
              ballot: entry.ballot,
              value: entry.value
            });
          }
        }
        return {ok: true, handled: 'ACCEPTED'};
      }

      case 'DECIDE': {
        this._observeBallot(msg.ballot);
        this._recordCommit(msg.slot, msg.ballot, msg.value);
        return {ok: true, handled: 'DECIDE'};
      }
    }
  }

  async _acceptSlotAndAwaitCommit(slot, ballot, value, signal) {
    if (signal?.aborted) throw new Error('Multi-Paxos accept aborted');
    const already = this.committed.get(slot);
    if (already) {
      return {ok: true, committed: already};
    }
    return new Promise((resolve) => {
      let timer;
      const onAbort = () => {
        clearTimeout(timer);
        const p = this.pendingSlotAccepts.get(slot);
        if (p) p.onSlotDone = null;
        this.pendingSlotAccepts.delete(slot);
        resolve({ok: false, reason: 'aborted'});
      };
      this.startAcceptSlot(slot, ballot, value);
      const pending = this.pendingSlotAccepts.get(slot);
      if (!pending) {
        resolve({ok: true, committed: this.committed.get(slot)});
        return;
      }
      timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        const p = this.pendingSlotAccepts.get(slot);
        if (p) p.onSlotDone = null;
        this.pendingSlotAccepts.delete(slot);
        resolve({ok: false, reason: 'timeout'});
      }, this.roundTimeoutMs);
      signal?.addEventListener('abort', onAbort, {once: true});
      pending.onSlotDone = (res) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(res);
      };
    });
  }

  async electLeader({fromSlot = this.committedWatermark(), signal} = {}) {
    if (signal?.aborted) throw new Error('Leader election aborted');
    for (let attempt = 0; attempt < this.maxRetries; attempt++) {
      if (signal?.aborted) throw new Error('Leader election aborted');
      const elecResult = await new Promise((resolve) => {
        let timer;
        const onAbort = () => {
          clearTimeout(timer);
          if (this.activeElection) this.activeElection.onDone = null;
          resolve({ok: false, reason: 'aborted'});
        };
        this.startLeaderElection({fromSlot});
        timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort);
          if (this.activeElection) this.activeElection.onDone = null;
          resolve({ok: false, reason: 'timeout'});
        }, this.roundTimeoutMs);
        signal?.addEventListener('abort', onAbort, {once: true});
        this.activeElection.onDone = (res) => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          resolve(res);
        };
      });

      if (elecResult.ok) {
        let recoveryOk = true;
        for (const step of elecResult.recoveryPlan) {
          if (this.committed.has(step.slot)) continue;
          const res = await this._acceptSlotAndAwaitCommit(step.slot, elecResult.ballot, step.value, signal);
          if (!res.ok) {
            if (res.reason === 'aborted') throw new Error('Leader recovery aborted');
            recoveryOk = false;
            break;
          }
        }
        if (recoveryOk) {
          return {
            leaderBallot: {...elecResult.ballot},
            recoveredSlots: elecResult.recoveryPlan.map((r) => r.slot),
            nextSlot: this.nextSlot
          };
        }
      } else if (elecResult.reason === 'aborted') {
        throw new Error('Leader election aborted');
      }

      if (attempt + 1 < this.maxRetries) {
        const delay = backoffDelayMs(attempt, this.roundTimeoutMs, this.nodeId);
        await new Promise((r) => setTimeout(r, delay));
      }
    }
    throw new Error(`Leader election failed after ${this.maxRetries} attempts (no quorum)`);
  }

  async propose(value, {signal} = {}) {
    if (signal?.aborted) throw new Error('Proposal aborted');
    const cleanTarget = cloneCanonicalValue(value);
    let lastAttemptedSlot = null;

    for (let attempt = 0; attempt < this.maxRetries; attempt++) {
      if (signal?.aborted) throw new Error('Proposal aborted');
      if (!this.leaderBallot) {
        await this.electLeader({fromSlot: this.committedWatermark(), signal});
        if (lastAttemptedSlot !== null) {
          const recovered = this.committed.get(lastAttemptedSlot);
          if (recovered && valuesEqual(recovered.value, cleanTarget)) {
            return {
              committed: true,
              slot: recovered.slot,
              ballot: {...recovered.ballot},
              value: cloneCanonicalValue(recovered.value)
            };
          }
        }
      }
      const slot = this.nextSlot++;
      lastAttemptedSlot = slot;
      if (slot >= this.maxSlots) {
        throw new RangeError('Multi-Paxos slot capacity exceeded');
      }
      const res = await this._acceptSlotAndAwaitCommit(slot, this.leaderBallot, cleanTarget, signal);
      if (res.ok) {
        const committed = res.committed;
        if (valuesEqual(committed.value, cleanTarget)) {
          return {
            committed: true,
            slot: committed.slot,
            ballot: {...committed.ballot},
            value: cloneCanonicalValue(committed.value)
          };
        }
        // Slot was already decided for an earlier value during recovery; retry on next slot.
        continue;
      }
      if (res.reason === 'aborted') {
        throw new Error('Proposal aborted');
      }
      this.leaderBallot = null;
      if (attempt + 1 < this.maxRetries) {
        const delay = backoffDelayMs(attempt, this.roundTimeoutMs, this.nodeId);
        await new Promise((r) => setTimeout(r, delay));
      }
    }
    throw new Error(`Multi-Paxos propose failed after ${this.maxRetries} attempts (no quorum)`);
  }

  stats() {
    return {
      nodeId: this.nodeId,
      isLeader: this.leaderBallot !== null,
      leaderBallot: this.leaderBallot ? {...this.leaderBallot} : null,
      nextSlot: this.nextSlot,
      committedCount: this.committed.size,
      committedWatermark: this.committedWatermark(),
      ...this._stats
    };
  }
}
