import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertValidBallot,
  canonicalValueJson,
  compareBallot,
  nextBallot,
  NO_OP,
  valuesEqual
} from '../src/consensus/ballot.mjs';
import {
  decodePaxosFrame,
  encodePaxosFrame,
  MAX_FRAME_BYTES,
  MAX_VALUE_BYTES,
  PAXOS_PROTOCOL_VERSION
} from '../src/consensus/wire.mjs';
import {createMemoryAcceptorStore} from '../src/consensus/storage.mjs';
import {BasicPaxosNode, MultiPaxosNode, quorumSize} from '../src/consensus/paxos.mjs';

function createPrng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

class SimNetwork {
  constructor(members, {clusterId = 'sim-cluster', seed = 1337} = {}) {
    this.clusterId = clusterId;
    this.members = [...members];
    this.nodes = new Map();
    this.stores = new Map();
    this.crashed = new Set();
    this.blockedLinks = new Set(); // `${from}->${to}`
    this.queue = [];
    this.rng = createPrng(seed);
    this.dropRate = 0;
    this.duplicateRate = 0;
    this.reorder = false;
  }

  linkKey(from, to) {
    return `${from}->${to}`;
  }

  partition(groupA, groupB) {
    for (const a of groupA) {
      for (const b of groupB) {
        this.blockedLinks.add(this.linkKey(a, b));
        this.blockedLinks.add(this.linkKey(b, a));
      }
    }
  }

  heal() {
    this.blockedLinks.clear();
  }

  crash(nodeId) {
    this.crashed.add(nodeId);
  }

  restart(nodeId, NodeClass, extraOpts = {}) {
    this.crashed.delete(nodeId);
    const prevStore = this.stores.get(nodeId);
    const snap = prevStore.snapshot();
    const restoredStore = createMemoryAcceptorStore();
    restoredStore.restore(snap);
    this.stores.set(nodeId, restoredStore);
    const node = new NodeClass({
      clusterId: this.clusterId,
      nodeId,
      members: this.members,
      store: restoredStore,
      send: (target, wire) => this.enqueue(nodeId, target, wire),
      ...extraOpts
    });
    this.nodes.set(nodeId, node);
    return node;
  }

  createCluster(NodeClass, extraOpts = {}) {
    for (const id of this.members) {
      const store = createMemoryAcceptorStore();
      this.stores.set(id, store);
      const node = new NodeClass({
        clusterId: this.clusterId,
        nodeId: id,
        members: this.members,
        store,
        send: (target, wire) => this.enqueue(id, target, wire),
        ...extraOpts
      });
      this.nodes.set(id, node);
    }
  }

  enqueue(from, to, wire) {
    if (this.crashed.has(from)) return;
    if (from !== to && this.blockedLinks.has(this.linkKey(from, to))) return;
    if (from !== to && this.dropRate > 0 && this.rng() < this.dropRate) return;
    this.queue.push({from, to, wire});
    if (from !== to && this.duplicateRate > 0 && this.rng() < this.duplicateRate) {
      this.queue.push({from, to, wire});
    }
  }

  stepOne() {
    if (this.queue.length === 0) return false;
    const idx = this.reorder ? Math.floor(this.rng() * this.queue.length) : 0;
    const [item] = this.queue.splice(idx, 1);
    if (this.crashed.has(item.to)) return true;
    this.nodes.get(item.to).receive(item.wire);
    return true;
  }

  drain(limit = 5000) {
    let steps = 0;
    while (this.queue.length > 0 && steps < limit) {
      this.stepOne();
      steps++;
    }
    if (this.queue.length > 0) {
      throw new Error('SimNetwork drain limit reached');
    }
    return steps;
  }
}

function attachAsyncDelivery(net) {
  // Replace synchronous queue with microtask/short-timer async delivery for async propose()/electLeader() tests.
  net.enqueue = (from, to, wire) => {
    if (net.crashed.has(from)) return;
    if (from !== to && net.blockedLinks.has(net.linkKey(from, to))) return;
    if (from !== to && net.dropRate > 0 && net.rng() < net.dropRate) return;
    const deliver = () => {
      if (net.crashed.has(to)) return;
      net.nodes.get(to)?.receive(wire);
    };
    const delay = net.reorder ? Math.floor(net.rng() * 8) : 0;
    setTimeout(deliver, delay);
    if (from !== to && net.duplicateRate > 0 && net.rng() < net.duplicateRate) {
      setTimeout(deliver, delay + 2);
    }
  };
}

test('ballot total ordering and canonical value serialization invariants', () => {
  const b1a = assertValidBallot({round: 1, proposerId: 'a'});
  const b1b = assertValidBallot({round: 1, proposerId: 'b'});
  const b2a = assertValidBallot({round: 2, proposerId: 'a'});
  assert.equal(compareBallot(null, b1a), -1);
  assert.equal(compareBallot(b1a, null), 1);
  assert.equal(compareBallot(b1a, b1a), 0);
  assert.equal(compareBallot(b1a, b1b), -1);
  assert.equal(compareBallot(b1b, b2a), -1);
  assert.deepEqual(nextBallot(b2a, 'c'), {round: 3, proposerId: 'c'});
  assert.equal(canonicalValueJson({b: 2, a: 1}), canonicalValueJson({a: 1, b: 2}));
  assert.equal(valuesEqual({x: [1, 2], y: -0}, {y: 0, x: [1, 2]}), true);
  assert.equal(quorumSize(3), 2);
  assert.equal(quorumSize(5), 3);
});

test('acceptor snapshot restore rejects inconsistent records atomically', () => {
  const store = createMemoryAcceptorStore({maxSlots: 4});
  store.setSlot(0, {
    promisedBallot: {round: 3, proposerId: 'leader'},
    acceptedBallot: {round: 2, proposerId: 'leader'},
    acceptedValue: {decision: 'kept'},
    hasAccepted: true
  });
  store.setLeaderPromise({round: 4, proposerId: 'leader'}, 1);
  const validSnapshot = store.snapshot();

  const corruptions = [
    (snapshot) => { snapshot.slots[0][1].acceptedBallot.round = 5; },
    (snapshot) => { snapshot.slots.push(snapshot.slots[0]); },
    (snapshot) => { snapshot.leaderPromise.fromSlot = 4; }
  ];
  for (const corrupt of corruptions) {
    const snapshot = JSON.parse(validSnapshot);
    corrupt(snapshot);
    assert.throws(() => store.restore(JSON.stringify(snapshot)));
    assert.equal(store.snapshot(), validSnapshot, 'rejected restore must not partially mutate the store');
  }
});

test('Basic Paxos happy-path consensus on 3-node and 5-node clusters', () => {
  for (const members of [
    ['n1', 'n2', 'n3'],
    ['n1', 'n2', 'n3', 'n4', 'n5']
  ]) {
    const net = new SimNetwork(members);
    net.createCluster(BasicPaxosNode);
    net.nodes.get('n1').startPrepare({cmd: 'set-epoch', epoch: 1});
    net.drain();
    for (const id of members) {
      assert.deepEqual(net.nodes.get(id).decided.value, {cmd: 'set-epoch', epoch: 1});
    }
  }
});

test('Basic Paxos safety under interleaved dueling proposers', () => {
  const members = ['a', 'b', 'c'];
  const net = new SimNetwork(members, {seed: 42});
  net.createCluster(BasicPaxosNode);

  // Proposer 'a' starts round 1, delivers PREPARE only to 'a' and 'b' (gets quorum promises), sends ACCEPT V1 only to 'a'.
  net.nodes.get('a').startPrepare({owner: 'a'}, {round: 1, proposerId: 'a'});
  // Deliver only PREPARE + PROMISE messages, holding ACCEPT messages from 'a'.
  const heldAccepts = [];
  while (net.queue.length > 0) {
    const msg = net.queue.shift();
    const parsed = JSON.parse(msg.wire);
    if (parsed.type === 'ACCEPT') {
      heldAccepts.push(msg);
      continue;
    }
    net.nodes.get(msg.to).receive(msg.wire);
  }
  assert.equal(heldAccepts.length, 3);

  // Now 'b' preempts acceptors at round 2 with candidate {owner: 'b'} BEFORE 'a's ACCEPT arrives.
  net.nodes.get('b').startPrepare({owner: 'b'}, {round: 2, proposerId: 'b'});
  net.drain();
  for (const id of members) {
    assert.deepEqual(net.nodes.get(id).decided.value, {owner: 'b'});
  }

  // Deliver stale round-1 ACCEPT from 'a'; acceptors MUST NACK and NEVER overwrite round-2 decision.
  for (const msg of heldAccepts) {
    net.nodes.get(msg.to).receive(msg.wire);
  }
  net.drain();
  for (const id of members) {
    assert.deepEqual(net.nodes.get(id).decided.value, {owner: 'b'});
  }
});

test('Basic Paxos Phase 2a MUST adopt value with highest acceptedBallot from promise quorum', () => {
  const members = ['a', 'b', 'c'];
  const net = new SimNetwork(members);
  net.createCluster(BasicPaxosNode);

  // 'a' accepted V1 at ballot (1, 'a'); 'c' accepted V2 at higher ballot (3, 'c').
  // Partition 'b' so the Phase-1 quorum for 'a' is strictly {'a', 'c'}.
  net.stores.get('a').setSlot(0, {
    promisedBallot: {round: 1, proposerId: 'a'},
    acceptedBallot: {round: 1, proposerId: 'a'},
    acceptedValue: {v: 'old-lower'},
    hasAccepted: true
  });
  net.stores.get('c').setSlot(0, {
    promisedBallot: {round: 3, proposerId: 'c'},
    acceptedBallot: {round: 3, proposerId: 'c'},
    acceptedValue: {v: 'highest-ballot-value'},
    hasAccepted: true
  });
  net.partition(['b'], ['a', 'c']);

  // Proposer 'a' tries round 4 with candidate 'new-candidate'; quorum {'a', 'c'} MUST adopt (3, 'c').
  net.nodes.get('a').startPrepare({v: 'new-candidate'}, {round: 4, proposerId: 'a'});
  net.drain();
  for (const id of ['a', 'c']) {
    assert.deepEqual(net.nodes.get(id).decided.value, {v: 'highest-ballot-value'});
  }
});

test('Crash fault tolerance: 1/3 and 2/5 crashed pass; 2/3 crashed fails closed', async () => {
  // 1/3 crashed -> passes
  const net3 = new SimNetwork(['n1', 'n2', 'n3']);
  net3.createCluster(BasicPaxosNode, {roundTimeoutMs: 60, maxRetries: 3});
  attachAsyncDelivery(net3);
  net3.crash('n3');
  const r1 = await net3.nodes.get('n1').propose({job: 'ok-1'});
  assert.equal(r1.decided, true);
  assert.deepEqual(r1.value, {job: 'ok-1'});

  // 2/5 crashed -> passes
  const net5 = new SimNetwork(['n1', 'n2', 'n3', 'n4', 'n5']);
  net5.createCluster(BasicPaxosNode, {roundTimeoutMs: 60, maxRetries: 3});
  attachAsyncDelivery(net5);
  net5.crash('n4');
  net5.crash('n5');
  const r2 = await net5.nodes.get('n1').propose({job: 'ok-5'});
  assert.equal(r2.decided, true);
  assert.deepEqual(r2.value, {job: 'ok-5'});

  // 2/3 crashed -> MUST fail closed without deciding
  const netFail = new SimNetwork(['n1', 'n2', 'n3']);
  netFail.createCluster(BasicPaxosNode, {roundTimeoutMs: 30, maxRetries: 2});
  attachAsyncDelivery(netFail);
  netFail.crash('n2');
  netFail.crash('n3');
  await assert.rejects(() => netFail.nodes.get('n1').propose({job: 'no-quorum'}), /no quorum/);
  assert.equal(netFail.nodes.get('n1').decided, null);
});

test('Network partition blocks minority, allows majority, and heals via SYNC_REQUEST without overwrite', async () => {
  const net = new SimNetwork(['n1', 'n2', 'n3']);
  net.createCluster(BasicPaxosNode, {roundTimeoutMs: 40, maxRetries: 2});
  attachAsyncDelivery(net);

  // Partition {n1} from {n2, n3}
  net.partition(['n1'], ['n2', 'n3']);
  await assert.rejects(() => net.nodes.get('n1').propose({side: 'minority'}), /no quorum/);
  assert.equal(net.nodes.get('n1').decided, null);

  // Majority {n2, n3} decides
  const res = await net.nodes.get('n2').propose({side: 'majority'});
  assert.deepEqual(res.value, {side: 'majority'});

  // Heal and sync n1
  net.heal();
  net.nodes.get('n1').send = (t, w) => {
    if (!net.crashed.has(t)) setTimeout(() => net.nodes.get(t).receive(w), 0);
  };
  net.nodes.get('n1').send('n2', encodePaxosFrame({
    v: PAXOS_PROTOCOL_VERSION,
    type: 'SYNC_REQUEST',
    clusterId: net.clusterId,
    from: 'n1',
    fromSlot: 0
  }));
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(net.nodes.get('n1').decided.value, {side: 'majority'});
});

test('Durable acceptor crash and restart preserves promisedBallot and acceptedValue', () => {
  const net = new SimNetwork(['n1', 'n2', 'n3']);
  net.createCluster(BasicPaxosNode);

  // Phase 1 & 2a at round 5 accepted on n2, then n2 crashes BEFORE DECIDE is emitted/learned.
  net.nodes.get('n1').startPrepare({durable: 'kept'}, {round: 5, proposerId: 'n1'});
  while (net.queue.length > 0) {
    const item = net.queue.shift();
    const msg = JSON.parse(item.wire);
    if (msg.type === 'ACCEPTED') continue; // drop all ACCEPTED
    net.nodes.get(item.to).receive(item.wire);
  }
  assert.equal(net.stores.get('n2').getSlot(0).hasAccepted, true);

  // Restart n2 from persisted store snapshot; reject lower round 4 PREPARE and preserve value for round 6.
  const n2Restarted = net.restart('n2', BasicPaxosNode);
  const resLow = n2Restarted.receive(
    encodePaxosFrame({
      v: PAXOS_PROTOCOL_VERSION,
      type: 'PREPARE',
      clusterId: net.clusterId,
      from: 'n3',
      slot: 0,
      ballot: {round: 4, proposerId: 'n3'},
      multi: false
    })
  );
  assert.equal(resLow.promised, false);

  // n3 proposes round 6 with a different candidate; n2's durable promise returns round-5 accepted value.
  net.nodes.get('n3').startPrepare({durable: 'must-not-win'}, {round: 6, proposerId: 'n3'});
  net.drain();
  for (const id of ['n1', 'n2', 'n3']) {
    assert.deepEqual(net.nodes.get(id).decided.value, {durable: 'kept'});
  }
});

test('Multi-Paxos steady-state 1-RTT optimization commits 5 slots with 1 Phase-1 prepare', async () => {
  const net = new SimNetwork(['a', 'b', 'c']);
  net.createCluster(MultiPaxosNode, {roundTimeoutMs: 100, maxRetries: 4});
  attachAsyncDelivery(net);

  const leader = net.nodes.get('a');
  await leader.electLeader();
  for (let i = 0; i < 5; i++) {
    const out = await leader.propose({seq: i});
    assert.equal(out.slot, i);
  }
  assert.equal(leader.stats().prepareSent, 1);
  assert.equal(leader.stats().acceptSent, 5);

  await new Promise((r) => setTimeout(r, 30));
  for (const id of ['a', 'b', 'c']) {
    const log = net.nodes.get(id).committedLog();
    assert.equal(log.length, 5);
    assert.deepEqual(
      log.map((e) => e.value),
      [{seq: 0}, {seq: 1}, {seq: 2}, {seq: 3}, {seq: 4}]
    );
  }
});

test('Multi-Paxos leader crash failover recovers partially accepted slot and continues log', async () => {
  const net = new SimNetwork(['a', 'b', 'c']);
  net.createCluster(MultiPaxosNode, {roundTimeoutMs: 100, maxRetries: 4});
  attachAsyncDelivery(net);

  const nodeA = net.nodes.get('a');
  await nodeA.electLeader();
  await nodeA.propose({step: 0});
  await nodeA.propose({step: 1});
  await new Promise((r) => setTimeout(r, 20));

  // Crash 'a' while slot 2 is partially accepted only on 'b' (not yet committed).
  net.crash('a');
  net.stores.get('b').setSlot(2, {
    promisedBallot: nodeA.leaderBallot,
    acceptedBallot: nodeA.leaderBallot,
    acceptedValue: {step: 'partial-2'},
    hasAccepted: true
  });

  // Node 'b' elects itself leader (from committed watermark 2), recovers slot 2 = 'partial-2', then proposes slot 3.
  const nodeB = net.nodes.get('b');
  const elec = await nodeB.electLeader();
  assert.deepEqual(elec.recoveredSlots, [2]);
  const s3 = await nodeB.propose({step: 3});
  assert.equal(s3.slot, 3);

  await new Promise((r) => setTimeout(r, 30));
  for (const id of ['b', 'c']) {
    const vals = net.nodes.get(id).committedLog().map((e) => e.value);
    assert.deepEqual(vals, [{step: 0}, {step: 1}, {step: 'partial-2'}, {step: 3}]);
  }
});

test('Multi-Paxos NO_OP gap filling and lagging peer SYNC_REQUEST catch-up', async () => {
  const net = new SimNetwork(['a', 'b', 'c']);
  net.createCluster(MultiPaxosNode, {roundTimeoutMs: 100, maxRetries: 4});
  attachAsyncDelivery(net);

  // Partition 'c' while 'a' & 'b' accept slot 0 and slot 2 (leaving slot 1 empty as a gap).
  net.partition(['c'], ['a', 'b']);
  const nodeA = net.nodes.get('a');
  await nodeA.electLeader();
  await nodeA.propose({k: 'zero'});

  // Directly simulate gap: slot 1 untouched, slot 2 accepted on 'b' at nodeA's ballot, then 'a' crashes and 'c' heals.
  net.stores.get('b').setSlot(2, {
    promisedBallot: nodeA.leaderBallot,
    acceptedBallot: nodeA.leaderBallot,
    acceptedValue: {k: 'two'},
    hasAccepted: true
  });
  net.crash('a');
  net.heal();

  // 'b' runs electLeader from slot 1 -> MUST fill slot 1 with NO_OP and recover slot 2 as {k: 'two'}.
  const nodeB = net.nodes.get('b');
  const elec = await nodeB.electLeader({fromSlot: 1});
  assert.deepEqual(elec.recoveredSlots, [1, 2]);
  assert.equal(nodeB.committed.get(1).isNoOp, true);
  assert.deepEqual(nodeB.committed.get(1).value, NO_OP);
  assert.deepEqual(nodeB.committed.get(2).value, {k: 'two'});

  // Lagging 'c' catches up on all slots from 0 via SYNC_REQUEST.
  net.nodes.get('c').requestSync(0);
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(
    net.nodes.get('c').committedLog().map((e) => e.value),
    [{k: 'zero'}, {k: 'two'}]
  );
  assert.deepEqual(
    net.nodes.get('c').committedLog({includeNoOp: true}).map((e) => e.value),
    [{k: 'zero'}, NO_OP, {k: 'two'}]
  );
});

test('Wire and security fail-closed validation rejects malformed, oversized, and unauthorized frames', () => {
  const allowedPeers = new Set(['a', 'b', 'c']);
  const clusterId = 'sec-cluster';
  const base = {
    v: PAXOS_PROTOCOL_VERSION,
    type: 'PREPARE',
    clusterId,
    from: 'a',
    slot: 0,
    ballot: {round: 1, proposerId: 'a'},
    multi: false
  };

  assert.throws(() => decodePaxosFrame('not-json', {clusterId, allowedPeers}), /Malformed/);
  assert.throws(() => decodePaxosFrame('x'.repeat(MAX_FRAME_BYTES + 1), {clusterId, allowedPeers}), /MAX_FRAME_BYTES/);
  assert.throws(() => decodePaxosFrame(JSON.stringify({...base, v: 'evil.v0'}), {clusterId, allowedPeers}), /version/);
  assert.throws(() => decodePaxosFrame(JSON.stringify({...base, type: 'EXEC_CODE'}), {clusterId, allowedPeers}), /type/);
  assert.throws(() => decodePaxosFrame(JSON.stringify({...base, clusterId: 'other'}), {clusterId, allowedPeers}), /mismatch/);
  assert.throws(() => decodePaxosFrame(JSON.stringify({...base, from: 'attacker'}), {clusterId, allowedPeers}), /Unauthorized/);
  assert.throws(() => decodePaxosFrame(JSON.stringify({...base, extra: 1}), {clusterId, allowedPeers}), /Unexpected/);
  assert.throws(() => decodePaxosFrame('{"__proto__":{},"v":"synapse.paxos.v1","type":"PREPARE","clusterId":"sec-cluster","from":"a","slot":0,"ballot":{"round":1,"proposerId":"a"},"multi":false}', {clusterId, allowedPeers}), /Forbidden/);

  const hugeVal = 'z'.repeat(MAX_VALUE_BYTES + 10);
  assert.throws(
    () =>
      encodePaxosFrame({
        v: PAXOS_PROTOCOL_VERSION,
        type: 'ACCEPT',
        clusterId,
        from: 'a',
        slot: 0,
        ballot: {round: 1, proposerId: 'a'},
        value: hugeVal
      }),
    /MAX_VALUE_BYTES/
  );

  // Node consent enforcement & rejected-frame counter
  assert.throws(
    () => new BasicPaxosNode({clusterId, nodeId: 'a', members: ['a', 'b', 'c'], send: () => {}, consent: false}),
    /consent/
  );
  const node = new BasicPaxosNode({clusterId, nodeId: 'a', members: ['a', 'b', 'c'], send: () => {}});
  const bad = node.receive('{"type":"PREPARE","from":"intruder"}');
  assert.equal(bad.ok, false);
  assert.equal(node.stats().framesRejected, 1);
});

test('Seeded randomized chaos property test: 35 multi-proposer rounds preserve Paxos safety', () => {
  for (let seed = 1; seed <= 35; seed++) {
    const members = ['n1', 'n2', 'n3', 'n4', 'n5'];
    const net = new SimNetwork(members, {seed});
    net.createCluster(BasicPaxosNode);
    net.dropRate = 0.25;
    net.duplicateRate = 0.25;
    net.reorder = true;

    // Fire 3 competing proposers across rounds with chaos enabled.
    net.nodes.get('n1').startPrepare({winner: 'n1'}, {round: 1, proposerId: 'n1'});
    net.nodes.get('n2').startPrepare({winner: 'n2'}, {round: 2, proposerId: 'n2'});
    net.nodes.get('n3').startPrepare({winner: 'n3'}, {round: 3, proposerId: 'n3'});
    net.drain(2000);

    // Disable drops and let recovery rounds advance ballot past any NACKs until all nodes decide.
    net.dropRate = 0;
    net.duplicateRate = 0.1;
    net.reorder = true;
    for (let r = 0; r < 3 && !net.nodes.get('n4').decided; r++) {
      net.nodes.get('n4').startPrepare({winner: 'n4'});
      net.drain(2000);
    }
    for (const id of members) {
      if (!net.nodes.get(id).decided) {
        net.nodes.get(id).send(
          'n4',
          encodePaxosFrame({
            v: PAXOS_PROTOCOL_VERSION,
            type: 'SYNC_REQUEST',
            clusterId: net.clusterId,
            from: id,
            fromSlot: 0
          })
        );
      }
    }
    net.drain(2000);

    const decidedValues = [];
    for (const id of members) {
      const d = net.nodes.get(id).decided;
      assert.ok(d !== null, `seed ${seed}: node ${id} failed to decide after recovery`);
      decidedValues.push(canonicalValueJson(d.value));
    }
    assert.equal(new Set(decidedValues).size, 1, `seed ${seed}: safety violation! ${decidedValues}`);
  }
});
