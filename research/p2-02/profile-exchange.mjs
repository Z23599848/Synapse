// Research-only P2-02 adapter over the authenticated P1 LabChannel.
import {authenticatedPeerBinding} from '../../src/transport/session.mjs';
import {decode64, randomNonce} from '../../src/identity/identity.mjs';
import {PROFILE_STORE_LIMITS, verifyProfileWire} from '../p2-01b/profile-store.mjs';

const encoder = new TextEncoder();
const MAX_REQUESTS = 32;

function check(value, message) {
  if (!value) throw new Error(message);
}

function exact(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    JSON.stringify(Object.keys(value)) === JSON.stringify(keys);
}

function allowed(callback, context) {
  try {
    const value = callback(Object.freeze(context));
    return value === true && !(value && typeof value.then === 'function');
  } catch {
    return false;
  }
}

function parseAdvertisement(wire) {
  check(typeof wire === 'string' && encoder.encode(wire).byteLength <= 3000, 'profile-discovery-frame-too-large');
  let message;
  try {
    message = JSON.parse(wire);
  } catch {
    throw new Error('invalid-profile-discovery-json');
  }
  check(
    exact(message, ['v', 'type', 'id', 'body']) && JSON.stringify(message) === wire &&
      message.v === 0 && message.type === 'PROFILE_ADVERTISE',
    'invalid-profile-discovery-message'
  );
  decode64(message.id, 16);
  check(exact(message.body, ['record']), 'invalid-profile-advertisement-body');
  check(
    typeof message.body.record === 'string' &&
      encoder.encode(message.body.record).byteLength <= PROFILE_STORE_LIMITS.MAX_WIRE_BYTES,
    'profile-wire-too-large'
  );
  return message;
}

export class ResearchProfileExchange {
  #identity;
  #networkId;
  #store;
  #clock;
  #allowAdmission;
  #allowSend;
  #allowReceive;
  #links = new Map();
  #events = [];
  #closed = false;

  constructor(identity, networkId, store, {
    clock = () => Date.now(),
    allowAdmission = () => false,
    allowSend = () => false,
    allowReceive = () => false
  } = {}) {
    decode64(networkId, 32);
    decode64(identity?.peerId, 32);
    check(store && typeof store.observe === 'function', 'profile-store-required');
    check(
      typeof clock === 'function' && typeof allowAdmission === 'function' &&
        typeof allowSend === 'function' && typeof allowReceive === 'function',
      'invalid-profile-exchange-policy'
    );
    this.#identity = identity;
    this.#networkId = networkId;
    this.#store = store;
    this.#clock = clock;
    this.#allowAdmission = allowAdmission;
    this.#allowSend = allowSend;
    this.#allowReceive = allowReceive;
  }

  #context(peerId, direction) {
    return {
      networkId: this.#networkId,
      localRootPeerId: this.#identity.peerId,
      peerId,
      direction
    };
  }

  #allowed(peerId, state, direction) {
    if (this.#closed || !state || this.#links.get(peerId) !== state || !state.link.ready || state.link.closed) {
      return false;
    }
    const binding = authenticatedPeerBinding(state.link);
    if (!binding || binding.local !== this.#identity.peerId || binding.peerId !== peerId) return false;
    const context = this.#context(peerId, direction);
    if (!allowed(this.#allowAdmission, context)) return false;
    return allowed(direction === 'send' ? this.#allowSend : this.#allowReceive, context);
  }

  attach(peerId, link) {
    decode64(peerId, 32);
    check(!this.#closed && !this.#links.has(peerId), 'invalid-profile-peer-link');
    const binding = authenticatedPeerBinding(link);
    check(
      binding && binding.local === this.#identity.peerId && binding.peerId === peerId,
      'profile-link-authentication-required'
    );
    check(allowed(this.#allowAdmission, this.#context(peerId, 'admission')), 'profile-peer-not-admitted');

    const state = {link, seen: new Set(), lastTransportBytes: null};
    this.#links.set(peerId, state);

    // Measure the exact P1 frame serialization while allowing LabChannel to send it.
    const originalSend = link.send;
    check(typeof originalSend === 'function', 'invalid-profile-link');
    link.send = function(type, nonce, payload) {
      if (type === 'DISCOVERY') {
        const frame = {v: 1, type, session: this.session, seq: this.tx + 1, nonce, payload};
        state.lastTransportBytes = encoder.encode(JSON.stringify(frame)).byteLength;
      }
      return originalSend.call(this, type, nonce, payload);
    };

    try {
      link.setDiscoveryHandler((wire) => this.#receive(peerId, state, wire));
    } catch (error) {
      this.#links.delete(peerId);
      throw error;
    }
    return Object.freeze({local: binding.local, peerId: binding.peerId});
  }

  async publish(peerId, wire) {
    const state = this.#links.get(peerId);
    check(this.#allowed(peerId, state, 'send'), 'profile-publication-denied');
    const verified = await verifyProfileWire(wire, {
      networkId: this.#networkId,
      rootPeerId: this.#identity.peerId,
      nowMs: this.#clock()
    });
    check(this.#allowed(peerId, state, 'send'), 'profile-publication-denied');
    const message = {
      v: 0,
      type: 'PROFILE_ADVERTISE',
      id: randomNonce(),
      body: {record: wire}
    };
    const discoveryWire = JSON.stringify(message);
    const discoveryBytes = encoder.encode(discoveryWire).byteLength;
    check(discoveryBytes <= 3000, 'profile-discovery-frame-too-large');
    state.link.sendDiscovery(discoveryWire);
    check(state.lastTransportBytes !== null, 'profile-transport-frame-not-measured');
    check(state.lastTransportBytes <= 4096, 'profile-transport-frame-too-large');
    return Object.freeze({
      queued: true,
      requestId: message.id,
      profileBytes: verified.wireBytes,
      discoveryBytes,
      transportBytes: state.lastTransportBytes,
      frame: discoveryWire
    });
  }

  async #receive(peerId, state, wire) {
    let requestId = null;
    try {
      check(this.#allowed(peerId, state, 'receive'), 'profile-reception-denied');
      const message = parseAdvertisement(wire);
      requestId = message.id;
      check(!state.seen.has(requestId), 'profile-request-replay');
      check(state.seen.size < MAX_REQUESTS, 'profile-request-budget-exceeded');
      state.seen.add(requestId);

      const verified = await verifyProfileWire(message.body.record, {
        networkId: this.#networkId,
        rootPeerId: peerId,
        nowMs: this.#clock()
      });
      check(this.#allowed(peerId, state, 'receive'), 'profile-reception-denied');
      const stored = await this.#store.observe(message.body.record, {
        rootPeerId: peerId,
        authorize: () => this.#allowed(peerId, state, 'receive')
      });
      const event = Object.freeze({
        requestId,
        ok: true,
        reason: stored.reason,
        applied: stored.applied,
        revision: stored.revision,
        profileBytes: verified.wireBytes,
        discoveryBytes: encoder.encode(wire).byteLength
      });
      this.#events.push(event);
      return event;
    } catch (error) {
      this.#events.push(Object.freeze({
        requestId,
        ok: false,
        error: String(error?.message ?? error)
      }));
      throw error;
    }
  }

  events() {
    return this.#events.map((event) => ({...event}));
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    this.#links.clear();
  }
}
