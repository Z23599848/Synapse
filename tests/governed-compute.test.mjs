import test from 'node:test';
import assert from 'node:assert/strict';
import {createIdentity} from '../src/identity/identity.mjs';
import {PeerLab} from '../src/transport/session.mjs';
import {createAuthenticatedMultiPaxos} from '../src/consensus/peerlab-bridge.mjs';
import {ComputeLeaseCoordinator} from '../src/consensus/lease-coordinator.mjs';
import {
  ConsentGovernor,
  DAY_MS,
  DISCLOSURE_ITEMS,
  DISCLOSURE_VERSION,
  HARD_LIMITS
} from '../src/compute/governor.mjs';
import {AllocationLedger, GUARD_REASONS, JobGuard, PeerRateLimiter} from '../src/compute/job-guard.mjs';
import {GovernedWorker, sha256Hex} from '../src/compute/governed-worker.mjs';
import {REFERENCE_KERNELS, REFERENCE_KERNEL_LIMITS} from '../src/compute/reference-kernels.mjs';

const MODEL = 'a'.repeat(64);
const ACK = Object.freeze({version: DISCLOSURE_VERSION, accepted: [...DISCLOSURE_ITEMS]});
const BUDGETS = Object.freeze({maxConcurrentJobs: 2, maxJobMs: 5000, maxJobBytes: 4096, maxDailyComputeMs: 60000});

function makeClock(start = 1000) {
  let t = start;
  let seq = 0;
  const timers = new Map();
  return {
    now: () => t,
    setTimer: (fn, ms) => {
      const id = ++seq;
      timers.set(id, {fn, at: t + ms});
      return id;
    },
    clearTimer: (id) => timers.delete(id),
    advance(ms) {
      t += ms;
      for (const [id, tm] of [...timers]) {
        if (tm.at <= t) {
          timers.delete(id);
          tm.fn();
        }
      }
    },
    pending: () => timers.size
  };
}

function b64(bytes) {
  return Buffer.from(bytes).toString('base64');
}

function frame(over = {}) {
  return JSON.stringify({
    v: 1,
    jobId: 'job-1',
    shardId: 'layer-1',
    kernel: 'sum-u8',
    modelHash: MODEL,
    inputB64: b64([1, 2, 3, 4]),
    deadlineMs: 1000,
    ...over
  });
}

function newGovernor(clock, extra = {}) {
  return new ConsentGovernor({now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, ...extra});
}

function optedIn(clock, over = {}) {
  const g = newGovernor(clock);
  g.optIn({acknowledgement: ACK, budgets: {...BUDGETS, ...over}});
  return g;
}

test('CMP-001 opt-in requires exact informed acknowledgement and bounded budgets, otherwise fails closed', () => {
  const clock = makeClock();
  const g = newGovernor(clock);
  assert.deepEqual(g.admit({jobId: 'j', bytes: 1, deadlineMs: 10}), {ok: false, reason: 'consent-required'});

  assert.throws(() => g.optIn({acknowledgement: {version: DISCLOSURE_VERSION, accepted: ['no-hidden-work']}, budgets: BUDGETS}), /Every disclosure item/);
  assert.throws(() => g.optIn({acknowledgement: {version: 'old', accepted: [...DISCLOSURE_ITEMS]}, budgets: BUDGETS}), /Invalid disclosure/);
  assert.throws(() => g.optIn({acknowledgement: {...ACK, extra: true}, budgets: BUDGETS}), /Invalid disclosure/);
  assert.throws(() => g.optIn({acknowledgement: ACK, budgets: {...BUDGETS, maxConcurrentJobs: HARD_LIMITS.maxConcurrentJobs + 1}}), /maxConcurrentJobs/);
  assert.throws(() => g.optIn({acknowledgement: ACK, budgets: {...BUDGETS, maxJobMs: 0}}), /maxJobMs/);
  assert.throws(() => g.optIn({acknowledgement: ACK, budgets: {...BUDGETS, surprise: 1}}), /Invalid budget fields/);
  assert.throws(() => g.optIn({acknowledgement: ACK, budgets: BUDGETS, foregroundOnly: 'yes'}), /foregroundOnly/);
  assert.equal(g.state, 'off');
  assert.equal(g.admit({jobId: 'j', bytes: 1, deadlineMs: 10}).reason, 'consent-required');

  const report = g.optIn({acknowledgement: ACK, budgets: BUDGETS});
  assert.equal(report.state, 'active');
  assert.equal(report.foregroundOnly, true);
  assert.throws(() => g.optIn({acknowledgement: ACK, budgets: BUDGETS}), /Already opted in/);
});

test('CMP-001 enforces concurrency, per-job bytes, duplicate ids, deadline clamp and rolling daily budget', () => {
  const clock = makeClock();
  const g = optedIn(clock, {maxConcurrentJobs: 2, maxJobMs: 500, maxDailyComputeMs: 800});
  const a = g.admit({jobId: 'a', bytes: 10, deadlineMs: 10000});
  assert.equal(a.ok, true);
  assert.equal(a.ticket.deadlineMs, 500, 'deadline clamped to maxJobMs');
  assert.equal(g.admit({jobId: 'a', bytes: 10, deadlineMs: 100}).reason, 'duplicate-job');
  assert.equal(g.admit({jobId: 'big', bytes: 4097, deadlineMs: 100}).reason, 'job-bytes-budget');
  assert.equal(g.admit({jobId: 'bad id!', bytes: 1, deadlineMs: 100}).reason, 'invalid-request');
  const b = g.admit({jobId: 'b', bytes: 10, deadlineMs: 100});
  assert.equal(b.ok, true);
  assert.equal(g.admit({jobId: 'c', bytes: 10, deadlineMs: 100}).reason, 'concurrency-budget');

  clock.advance(100);
  b.ticket.done();
  clock.advance(300);
  a.ticket.done();
  assert.equal(g.report().usedMs, 100 + 400);

  const c = g.admit({jobId: 'c', bytes: 1, deadlineMs: 10000});
  assert.equal(c.ok, true);
  assert.equal(c.ticket.deadlineMs, 300, 'deadline clamped to remaining daily budget');
  clock.advance(300);
  assert.equal(c.ticket.signal.aborted, true);
  assert.equal(c.ticket.signal.reason, 'deadline-exceeded');
  assert.equal(g.admit({jobId: 'd', bytes: 1, deadlineMs: 10}).reason, 'daily-budget-exhausted');

  clock.advance(DAY_MS);
  assert.equal(g.admit({jobId: 'd', bytes: 1, deadlineMs: 10}).ok, true, 'daily window rolls over');
  assert.equal(clock.pending(), 1);
});

test('CMP-001 pause and revoke abort in-flight work synchronously; revoke requires fresh consent', async () => {
  const clock = makeClock();
  const seen = [];
  const g = newGovernor(clock, {onTerminate: (info) => { seen.push(info); }});
  g.optIn({acknowledgement: ACK, budgets: BUDGETS});
  const a = g.admit({jobId: 'a', bytes: 1, deadlineMs: 1000});
  const b = g.admit({jobId: 'b', bytes: 1, deadlineMs: 1000});
  assert.equal(g.activeCount, 2);

  g.pause();
  assert.equal(g.activeCount, 0);
  assert.equal(a.ticket.signal.reason, 'paused');
  assert.equal(b.ticket.signal.reason, 'paused');
  assert.equal(g.admit({jobId: 'c', bytes: 1, deadlineMs: 10}).reason, 'paused');
  assert.equal(clock.pending(), 0, 'no timers survive pause');

  g.resume();
  const c = g.admit({jobId: 'c', bytes: 1, deadlineMs: 1000});
  assert.equal(c.ok, true);

  g.revoke();
  await g.settled();
  assert.equal(g.activeCount, 0);
  assert.equal(c.ticket.signal.reason, 'consent-revoked');
  assert.equal(g.report().budgets, null);
  assert.equal(g.admit({jobId: 'd', bytes: 1, deadlineMs: 10}).reason, 'consent-revoked');
  assert.throws(() => g.resume(), /Not paused/);
  assert.deepEqual(seen.map((s) => `${s.jobId}:${s.reason}`), ['a:paused', 'b:paused', 'c:consent-revoked']);
  assert.equal(clock.pending(), 0);

  g.optIn({acknowledgement: ACK, budgets: BUDGETS});
  assert.equal(g.admit({jobId: 'e', bytes: 1, deadlineMs: 10}).ok, true, 're-consent restores service');
});

test('CMP-001 foreground-only policy preempts on hidden and blocks admission until visible again', () => {
  const clock = makeClock();
  const g = optedIn(clock);
  const a = g.admit({jobId: 'a', bytes: 1, deadlineMs: 1000});
  g.setVisibility('hidden');
  assert.equal(a.ticket.signal.reason, 'background-preempt');
  assert.equal(g.report().suspended, true);
  assert.equal(g.admit({jobId: 'b', bytes: 1, deadlineMs: 10}).reason, 'background-suspended');
  g.setVisibility('visible');
  assert.equal(g.admit({jobId: 'b', bytes: 1, deadlineMs: 10}).ok, true);
  assert.throws(() => g.setVisibility('minimised'), /Invalid visibility/);

  const bg = newGovernor(clock);
  bg.optIn({acknowledgement: ACK, budgets: BUDGETS, foregroundOnly: false});
  const c = bg.admit({jobId: 'c', bytes: 1, deadlineMs: 1000});
  bg.setVisibility('hidden');
  assert.equal(c.ticket.signal.aborted, false, 'explicit background opt-in keeps running');
  assert.equal(bg.admit({jobId: 'd', bytes: 1, deadlineMs: 10}).ok, true);
});

test('SEC-002 guard accepts only data-only envelopes for allowlisted kernels and models', async () => {
  const peer = (await createIdentity()).peerId;
  const guard = new JobGuard({kernels: REFERENCE_KERNEL_LIMITS, models: [MODEL]});
  const ok = guard.inspect(peer, frame());
  assert.equal(ok.ok, true);
  assert.deepEqual([...ok.job.input], [1, 2, 3, 4]);
  assert.equal(guard.ledger.count, 1);
  ok.release();
  ok.release();
  assert.equal(guard.ledger.count, 0);
  assert.equal(guard.ledger.totalReserved, 0);

  const cases = [
    ['unknown kernel', frame({kernel: 'eval'}), 'kernel-not-allowed'],
    ['wasm-ish kernel name', frame({kernel: 'x'.repeat(40)}), 'kernel-not-allowed'],
    ['unknown model', frame({modelHash: 'b'.repeat(64)}), 'model-not-allowed'],
    ['code field', frame({code: 'process.exit(1)'}), 'invalid-envelope'],
    ['url field', frame({url: 'https://evil.example/payload.wasm'}), 'invalid-envelope'],
    ['missing field', JSON.stringify({v: 1, jobId: 'x'}), 'invalid-envelope'],
    ['bad version', frame({v: 2}), 'invalid-envelope'],
    ['bad job id', frame({jobId: '../etc/passwd'}), 'invalid-envelope'],
    ['deadline too small', frame({deadlineMs: 1}), 'invalid-envelope'],
    ['deadline too large', frame({deadlineMs: 120001}), 'invalid-envelope'],
    ['float deadline', frame({deadlineMs: 100.5}), 'invalid-envelope'],
    ['bad base64', frame({inputB64: '***'}), 'invalid-envelope'],
    ['unpadded base64', frame({inputB64: 'AAA'}), 'invalid-envelope'],
    ['input over kernel cap', frame({inputB64: b64(new Uint8Array(32769))}), 'input-too-large'],
    ['array root', '[1,2,3]', 'invalid-envelope'],
    ['null root', 'null', 'invalid-envelope'],
    ['number root', '42', 'invalid-envelope'],
    ['not json', '{nope', 'malformed-json'],
    ['proto pollution', '{"__proto__":{"admin":true},"v":1}', 'forbidden-key'],
    ['nested constructor', '{"v":1,"jobId":{"constructor":{"prototype":{}}}}', 'forbidden-key'],
    ['deep nesting', '{"a":{"b":{"c":{"d":1}}}}', 'invalid-envelope'],
    ['oversize frame', 'x'.repeat(65537), 'frame-too-large'],
    ['multibyte oversize', '\u20ac'.repeat(30000), 'frame-too-large']
  ];
  for (const [label, wire, reason] of cases) {
    const g = new JobGuard({kernels: REFERENCE_KERNEL_LIMITS, models: [MODEL], limits: {rate: {capacity: 1000, refillPerSec: 1000, maxStrikes: 100000}}});
    const res = g.inspect(peer, wire);
    assert.equal(res.ok, false, label);
    assert.equal(res.reason, reason, label);
    assert.equal(g.ledger.count, 0, `${label}: no reservation leaked`);
  }
  assert.equal(guard.inspect(peer, 12345).reason, 'malformed-json');
  assert.equal(guard.inspect('not-a-peer', frame()).reason, 'invalid-peer');
  assert.equal(Object.getPrototypeOf({}).admin, undefined, 'Object.prototype was not polluted');
  assert.ok(Object.keys(guard.stats.rejected).every((r) => GUARD_REASONS.includes(r)));
});

test('SEC-002 per-peer rate limiting refills, bans repeat offenders, and fails closed when the table is full', async () => {
  let t = 0;
  const lim = new PeerRateLimiter({capacity: 3, refillPerSec: 1, maxPeers: 2, maxStrikes: 2, banMs: 5000, now: () => t});
  assert.equal(lim.take('p1'), null);
  assert.equal(lim.take('p1'), null);
  assert.equal(lim.take('p1'), null);
  assert.equal(lim.take('p1'), 'rate-limited');
  t = 1000;
  assert.equal(lim.take('p1'), null, 'one token refilled after 1s');
  assert.equal(lim.take('p1'), 'rate-limited');

  assert.equal(lim.take('p2'), null);
  assert.equal(lim.take('p3'), 'rate-table-full', 'new peer rejected while table is full of active peers');
  t = 10000;
  assert.equal(lim.take('p3'), null, 'idle peers are purged to admit a new one');
  assert.ok(lim.size <= 2);

  const peer = (await createIdentity()).peerId;
  const guard = new JobGuard({kernels: REFERENCE_KERNEL_LIMITS, models: [MODEL], limits: {rate: {capacity: 100, refillPerSec: 100, maxPeers: 8, maxStrikes: 3, banMs: 5000}}, now: () => t});
  for (let i = 0; i < 3; i++) assert.equal(guard.inspect(peer, '{bad').reason, 'malformed-json');
  assert.equal(guard.inspect(peer, frame()).reason, 'peer-banned', 'valid frame also refused during ban');
  t += 5001;
  const ok = guard.inspect(peer, frame());
  assert.equal(ok.ok, true, 'ban expires');
  ok.release();
});

test('SEC-002 allocation ledger caps total reservation and rejects duplicate job ids', () => {
  const ledger = new AllocationLedger(1000);
  const r1 = ledger.reserve('a', 600);
  assert.throws(() => ledger.reserve('b', 401), (e) => e.reason === 'allocation-cap');
  assert.throws(() => ledger.reserve('a', 1), (e) => e.reason === 'duplicate-job');
  const r2 = ledger.reserve('b', 400);
  assert.equal(ledger.totalReserved, 1000);
  r1();
  r1();
  assert.equal(ledger.totalReserved, 400);
  r2();
  assert.equal(ledger.totalReserved, 0);
  assert.throws(() => ledger.reserve('c', -1), (e) => e.reason === 'allocation-cap');

  const guard = new JobGuard({kernels: REFERENCE_KERNEL_LIMITS, models: [MODEL], limits: {maxTotalReservedBytes: 600, rate: {capacity: 1000, refillPerSec: 1000, maxStrikes: 100000}}});
  const big = b64(new Uint8Array(40));
  const peer = 'A'.repeat(43);
  const first = guard.inspect(peer, frame({jobId: 'one', inputB64: big}));
  const second = guard.inspect(peer, frame({jobId: 'two', inputB64: big}));
  const third = guard.inspect(peer, frame({jobId: 'three', inputB64: big}));
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(third.reason, 'allocation-cap');
  assert.equal(guard.inspect(peer, frame({jobId: 'one', inputB64: big})).reason, 'duplicate-job');
  first.release();
  assert.equal(guard.inspect(peer, frame({jobId: 'three', inputB64: big})).ok, true);
});

test('SEC-002 seeded fuzz never throws, never leaks reservations, and only accepts well-formed envelopes', async () => {
  const peer = (await createIdentity()).peerId;
  const guard = new JobGuard({kernels: REFERENCE_KERNEL_LIMITS, models: [MODEL], limits: {rate: {capacity: 100000, refillPerSec: 100000, maxStrikes: 1e9}}});
  let seed = 0x5eed1234;
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const alphabet = ['{', '}', '[', ']', '"', ':', ',', '__proto__', 'constructor', 'v', '1', 'jobId', 'kernel', 'null', 'true', '\u0000', '\u20ac', ' ', '9e999'];
  let accepted = 0;
  for (let i = 0; i < 1500; i++) {
    let wire;
    const mode = i % 3;
    if (mode === 0) {
      wire = Array.from({length: Math.floor(rnd() * 40)}, () => alphabet[Math.floor(rnd() * alphabet.length)]).join('');
    } else if (mode === 1) {
      const base = JSON.parse(frame({jobId: `f${i}`}));
      const keys = Object.keys(base);
      const k = keys[Math.floor(rnd() * keys.length)];
      base[k] = [null, 1.5, -1, 'x', {}, [], true, '__proto__', 'A'.repeat(70000 * (rnd() < 0.1 ? 1 : 0))][Math.floor(rnd() * 9)];
      wire = JSON.stringify(base);
    } else {
      wire = frame({jobId: `ok${i}`, inputB64: b64(new Uint8Array(Math.floor(rnd() * 64)))});
    }
    const res = guard.inspect(peer, wire);
    if (res.ok) {
      accepted++;
      assert.ok(res.job.input instanceof Uint8Array);
      res.release();
    } else {
      assert.ok(GUARD_REASONS.includes(res.reason));
    }
  }
  assert.ok(accepted >= 400, `valid envelopes still accepted (${accepted})`);
  assert.equal(guard.ledger.count, 0);
  assert.equal(guard.ledger.totalReserved, 0);
  assert.equal(Object.getPrototypeOf({}).polluted, undefined);
});

class MockChannel extends EventTarget {
  readyState = 'connecting';
  bufferedAmount = 0;
  label = 'synapse-p1';
  ordered = true;
  maxRetransmits = null;
  maxPacketLifeTime = null;
  other = null;
  send(data) {
    queueMicrotask(() => {
      if (this.readyState === 'open' && this.other?.readyState === 'open') {
        this.other.dispatchEvent(new MessageEvent('message', {data}));
      }
    });
  }
  close() {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.dispatchEvent(new Event('close'));
    if (this.other && this.other.readyState !== 'closed') {
      const peer = this.other;
      queueMicrotask(() => peer.close());
    }
  }
  open() {
    this.readyState = 'open';
    this.dispatchEvent(new Event('open'));
  }
}

class MockPC extends EventTarget {
  iceGatheringState = 'complete';
  connectionState = 'new';
  dc = null;
  createDataChannel(label) {
    this.dc = new MockChannel();
    this.dc.label = label;
    return this.dc;
  }
  async createOffer() { return {type: 'offer', sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n'}; }
  async createAnswer() { return {type: 'answer', sdp: 'v=0\r\no=- 2 2 IN IP4 127.0.0.1\r\n'}; }
  async setLocalDescription(d) { this.localDescription = d; }
  async setRemoteDescription(d) { this.remoteDescription = d; }
  close() { this.connectionState = 'closed'; this.dc?.close(); }
}

async function connectPair(t, idA, idB) {
  const pcA = new MockPC();
  const pcB = new MockPC();
  const peerA = new PeerLab(idA, idB.peerId, {pcFactory: () => pcA});
  const peerB = new PeerLab(idB, idA.peerId, {pcFactory: () => pcB});
  t.after(() => { peerA.close(); peerB.close(); });
  const offer = await peerA.offer();
  const answer = await peerB.answer(offer);
  await peerA.accept(answer);
  const chA = pcA.dc;
  const chB = new MockChannel();
  chA.other = chB;
  chB.other = chA;
  const ev = new Event('datachannel');
  ev.channel = chB;
  pcB.dispatchEvent(ev);
  chA.open();
  chB.open();
  for (let i = 0; i < 40; i++) {
    if (peerA.state === 'ready' && peerB.state === 'ready') break;
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.equal(peerA.state, 'ready');
  assert.equal(peerB.state, 'ready');
  return {peerA, peerB};
}

async function mesh(t) {
  const ids = await Promise.all([createIdentity(), createIdentity(), createIdentity()]);
  const members = ids.map((i) => i.peerId);
  const peers = ids.map((id) =>
    createAuthenticatedMultiPaxos({clusterId: 'cmp001-test', localPeerId: id.peerId, members, roundTimeoutMs: 120, maxRetries: 4})
  );
  for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) {
    const {peerA, peerB} = await connectPair(t, ids[i], ids[j]);
    peers[i].bridge.attach(peerA.protocol);
    peers[j].bridge.attach(peerB.protocol);
  }
  const leases = peers.map(({node}) => new ComputeLeaseCoordinator({node}));
  await peers[0].node.electLeader();
  return {ids, members, peers, leases};
}

function workerFor(m, extra = {}) {
  const governor = new ConsentGovernor();
  const guard = new JobGuard({kernels: REFERENCE_KERNEL_LIMITS, models: [MODEL], ...extra});
  const worker = new GovernedWorker({workerId: m.ids[0].peerId, governor, guard, leases: m.leases[0], kernels: REFERENCE_KERNELS});
  return {governor, guard, worker};
}

const optIn = (governor, over = {}) =>
  governor.optIn({acknowledgement: ACK, budgets: {maxConcurrentJobs: 2, maxJobMs: 5000, maxJobBytes: 4096, maxDailyComputeMs: 60000, ...over}});

const settle = () => new Promise((r) => setTimeout(r, 60));

test('CMP-001/SEC-002 over 3-peer authenticated Multi-Paxos: consent gate, completion, malformed floods and revoke replicate through leases', async (t) => {
  const m = await mesh(t);
  const {governor, guard, worker} = workerFor(m, {limits: {rate: {capacity: 12, refillPerSec: 1, maxStrikes: 1000}}});
  const requester = m.ids[1].peerId;
  const committed = () => m.peers[0].node.committedLog({includeNoOp: false}).length;

  const noConsent = await worker.handleFrame(requester, frame());
  assert.deepEqual(noConsent, {accepted: false, stage: 'consent', reason: 'consent-required'});
  assert.equal(committed(), 0, 'no consent => no Paxos slot, no compute');

  optIn(governor);
  const done = await worker.handleFrame(requester, frame({jobId: 'job-ok'}));
  assert.equal(done.accepted, true);
  assert.equal(done.completed, true);
  assert.equal(done.resultHash, await sha256Hex(Uint8Array.of(0, 0, 0, 10)));
  assert.equal(committed(), 2);

  const before = committed();
  const garbage = ['{nope', frame({kernel: 'eval'}), frame({code: 'x'}), '{"__proto__":{"a":1}}', frame({modelHash: 'c'.repeat(64)}), 'x'.repeat(70000)];
  for (const wire of garbage) {
    const res = await worker.handleFrame(requester, wire);
    assert.equal(res.accepted, false);
    assert.equal(res.stage, 'guard');
  }
  assert.equal(committed(), before, 'hostile frames never reach consensus');

  let limited = 0;
  for (let i = 0; i < 20; i++) {
    const res = await worker.handleFrame(requester, '{bad');
    if (res.reason === 'rate-limited') limited++;
  }
  assert.ok(limited >= 10, `flood is rate limited (${limited})`);
  assert.equal(committed(), before);

  await settle();
  const snapshots = m.leases.map((l) => l.snapshot());
  assert.deepEqual(snapshots[1], snapshots[0]);
  assert.deepEqual(snapshots[2], snapshots[0]);
  assert.equal(snapshots[2].leases[0].status, 'completed');
  assert.equal(guard.ledger.count, 0);
  assert.equal(governor.activeCount, 0);
});

test('CMP-001 revoking consent mid-job aborts execution and replicates LEASE_REVOKE to every peer', async (t) => {
  const m = await mesh(t);
  const {governor, guard, worker} = workerFor(m, {limits: {rate: {capacity: 100, refillPerSec: 100}}});
  const requester = m.ids[1].peerId;
  optIn(governor);

  const hold = b64(Uint8Array.of(0, 0, 0x27, 0x10));
  const running = worker.handleFrame(requester, frame({jobId: 'long', kernel: 'hold-until-abort', inputB64: hold, deadlineMs: 5000}));
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(governor.activeCount, 1);

  governor.revoke();
  assert.equal(governor.activeCount, 0, 'revocation stops work synchronously');
  const res = await running;
  assert.equal(res.accepted, true);
  assert.equal(res.completed, false);
  assert.equal(res.reason, 'consent-revoked');

  await settle();
  for (const l of m.leases) {
    const lease = l.getLease('long', 'layer-1');
    assert.equal(lease.status, 'revoked');
    assert.equal(lease.revokeReason, 'consent-revoked');
    assert.equal(lease.owner, m.ids[0].peerId);
  }
  const after = await worker.handleFrame(requester, frame({jobId: 'after'}));
  assert.deepEqual(after, {accepted: false, stage: 'consent', reason: 'consent-revoked'});
  assert.equal(m.leases[0].getLease('after', 'layer-1'), null);
  assert.equal(guard.ledger.count, 0);
});

test('CMP-001 deadline expiry and background preemption revoke the replicated lease with an explicit reason', async (t) => {
  const m = await mesh(t);
  const {governor, guard, worker} = workerFor(m, {limits: {rate: {capacity: 100, refillPerSec: 100}}});
  const requester = m.ids[1].peerId;
  optIn(governor);
  const hold = b64(Uint8Array.of(0, 0, 0x27, 0x10));

  const late = await worker.handleFrame(requester, frame({jobId: 'late', kernel: 'hold-until-abort', inputB64: hold, deadlineMs: 150}));
  assert.equal(late.completed, false);
  assert.equal(late.reason, 'deadline-exceeded');

  const bg = worker.handleFrame(requester, frame({jobId: 'bg', kernel: 'hold-until-abort', inputB64: hold, deadlineMs: 5000}));
  await new Promise((r) => setTimeout(r, 80));
  governor.setVisibility('hidden');
  const preempted = await bg;
  assert.equal(preempted.completed, false);
  assert.equal(preempted.reason, 'background-preempt');
  const blocked = await worker.handleFrame(requester, frame({jobId: 'bg2'}));
  assert.equal(blocked.reason, 'background-suspended');
  governor.setVisibility('visible');
  const resumed = await worker.handleFrame(requester, frame({jobId: 'bg3'}));
  assert.equal(resumed.completed, true);

  await settle();
  for (const l of m.leases) {
    assert.equal(l.getLease('late', 'layer-1').revokeReason, 'deadline-exceeded');
    assert.equal(l.getLease('bg', 'layer-1').revokeReason, 'background-preempt');
    assert.equal(l.getLease('bg3', 'layer-1').status, 'completed');
  }
  assert.equal(guard.ledger.count, 0);
  assert.equal(governor.activeCount, 0);
});
