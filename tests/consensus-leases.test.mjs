import test from 'node:test';
import assert from 'node:assert/strict';
import {createIdentity, randomNonce} from '../src/identity/identity.mjs';
import {LabChannel, PeerLab} from '../src/transport/session.mjs';
import {
  createAuthenticatedMultiPaxos,
  MAX_PEERLAB_PAXOS_BYTES,
  PeerLabConsensusBridge
} from '../src/consensus/peerlab-bridge.mjs';
import {
  applyLeaseLog,
  ComputeLeaseCoordinator,
  validateLeaseCommand
} from '../src/consensus/lease-coordinator.mjs';
import {encodePaxosFrame, PAXOS_PROTOCOL_VERSION} from '../src/consensus/wire.mjs';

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
  remotePc = null;

  createDataChannel(label) {
    this.dc = new MockChannel();
    this.dc.label = label;
    return this.dc;
  }

  async createOffer() {
    return {type: 'offer', sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n'};
  }

  async createAnswer() {
    return {type: 'answer', sdp: 'v=0\r\no=- 2 2 IN IP4 127.0.0.1\r\n'};
  }

  async setLocalDescription(d) {
    this.localDescription = d;
  }

  async setRemoteDescription(d) {
    this.remoteDescription = d;
  }

  close() {
    this.connectionState = 'closed';
    this.dc?.close();
  }
}

async function connectPeerPair(t, idA, idB) {
  const pcA = new MockPC();
  const pcB = new MockPC();
  pcA.remotePc = pcB;
  pcB.remotePc = pcA;

  const peerA = new PeerLab(idA, idB.peerId, {pcFactory: () => pcA});
  const peerB = new PeerLab(idB, idA.peerId, {pcFactory: () => pcB});
  t.after(() => {
    peerA.close();
    peerB.close();
  });

  const offer = await peerA.offer();
  const answer = await peerB.answer(offer);
  await peerA.accept(answer);

  // Wire the virtual datachannel pair cleanly after verified handshake
  const chA = pcA.dc;
  const chB = new MockChannel();
  chA.other = chB;
  chB.other = chA;
  pcB.dc = chB;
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

async function setupAuthenticatedCluster(t, clusterId = 'auth-cluster') {
  const ids = await Promise.all([createIdentity(), createIdentity(), createIdentity()]);
  const members = ids.map((i) => i.peerId);
  const nodes = ids.map((id) =>
    createAuthenticatedMultiPaxos({
      clusterId,
      localPeerId: id.peerId,
      members,
      roundTimeoutMs: 120,
      maxRetries: 4
    })
  );

  const pairs = [
    [0, 1],
    [0, 2],
    [1, 2]
  ];
  const links = [];
  for (const [i, j] of pairs) {
    const {peerA, peerB} = await connectPeerPair(t, ids[i], ids[j]);
    nodes[i].bridge.attach(peerA.protocol);
    nodes[j].bridge.attach(peerB.protocol);
    links.push({i, j, peerA, peerB});
  }

  return {ids, members, nodes, links};
}

test('Authenticated 3-peer PeerLab Multi-Paxos quorum commits ordered log across all members', async (t) => {
  const {nodes} = await setupAuthenticatedCluster(t, 'auth-quorum-1');
  await nodes[0].node.electLeader();
  for (let k = 0; k < 3; k++) {
    const res = await nodes[0].node.propose({task: `shard-${k}`});
    assert.equal(res.slot, k);
  }
  await new Promise((r) => setTimeout(r, 40));
  for (const {node} of nodes) {
    assert.deepEqual(
      node.committedLog().map((e) => e.value),
      [{task: 'shard-0'}, {task: 'shard-1'}, {task: 'shard-2'}]
    );
  }
  assert.equal(nodes[0].node.stats().prepareSent, 1);
});

test('PeerLabConsensusBridge rejects spoofed sender frames fail-closed', async (t) => {
  const {ids, nodes, links} = await setupAuthenticatedCluster(t, 'spoof-test');
  // Find link between node 0 and node 1 (peerB -> peerA)
  const link01 = links.find((l) => l.i === 0 && l.j === 1);
  // Node 1 sends a valid Paxos frame over its authenticated channel to Node 0, claiming from === ids[2].peerId!
  const spoofedWire = encodePaxosFrame({
    v: PAXOS_PROTOCOL_VERSION,
    type: 'PREPARE',
    clusterId: 'spoof-test',
    from: ids[2].peerId,
    slot: 0,
    ballot: {round: 99, proposerId: ids[2].peerId},
    multi: true
  });
  link01.peerB.protocol.sendDiscovery(spoofedWire);
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(nodes[0].bridge.stats().spoofRejected, 1);
  assert.equal(nodes[0].node.stats().committedCount, 0);
  assert.equal(nodes[0].node.store.getLeaderPromise().ballot, null);
});

test('PeerLabConsensusBridge rejects unauthenticated LabChannel, duplicate attach, and >3000B frames', async (t) => {
  const [idA, idB, idC] = await Promise.all([createIdentity(), createIdentity(), createIdentity()]);
  const members = [idA.peerId, idB.peerId, idC.peerId];
  const bridge = new PeerLabConsensusBridge({
    clusterId: 'bounds-test',
    localPeerId: idA.peerId,
    members,
    onFrame: () => {}
  });

  // Unauthenticated raw LabChannel (not created via PeerLab)
  const ch1 = new MockChannel();
  const ch2 = new MockChannel();
  ch1.other = ch2;
  ch2.other = ch1;
  const session = randomNonce();
  const lc1 = new LabChannel(ch1, session);
  const lc2 = new LabChannel(ch2, session);
  t.after(() => {
    lc1.close();
    lc2.close();
  });
  ch1.open();
  ch2.open();
  await new Promise((r) => setTimeout(r, 10));
  assert.throws(() => bridge.attach(lc1), /Authenticated ready LabChannel required/);

  // Real PeerLab link for duplicate attach & oversize checks
  const {peerA} = await connectPeerPair(t, idA, idB);
  bridge.attach(peerA.protocol);
  assert.throws(() => bridge.attach(peerA.protocol), /already attached/);

  const oversizeWire = 'x'.repeat(MAX_PEERLAB_PAXOS_BYTES + 1);
  assert.throws(() => bridge.send(idB.peerId, oversizeWire), /exceeds PeerLab discovery limit/);
  assert.equal(bridge.stats().oversizeRejected, 1);
});

test('ComputeLeaseCoordinator enforces mutual exclusion, monotonic epochs, renewal, and expiry failover', async (t) => {
  const {ids, nodes} = await setupAuthenticatedCluster(t, 'lease-rules');
  const coordA = new ComputeLeaseCoordinator({node: nodes[0].node});
  const coordB = new ComputeLeaseCoordinator({node: nodes[1].node});
  const modelHash = 'a'.repeat(64);
  const resultHash = 'b'.repeat(64);

  // 1. Worker C acquires (job-1, layer-1) at epoch 1, issuedAt 1000, ttl 500 (expiresAt 1500)
  const acq1 = await coordA.acquireLease({
    jobId: 'job-1',
    shardId: 'layer-1',
    workerId: ids[2].peerId,
    leaseEpoch: 1,
    modelHash,
    ttlMs: 500,
    issuedAt: 1000
  });
  assert.equal(acq1.applied, true);
  assert.equal(acq1.reason, 'acquired');
  assert.equal(acq1.lease.owner, ids[2].peerId);

  // 2. Competing acquire before expiry (issuedAt 1200 < 1500) MUST fail closed even with epoch 2
  const conflict = await coordA.acquireLease({
    jobId: 'job-1',
    shardId: 'layer-1',
    workerId: ids[1].peerId,
    leaseEpoch: 2,
    modelHash,
    ttlMs: 500,
    issuedAt: 1200
  });
  assert.equal(conflict.applied, false);
  assert.equal(conflict.reason, 'lease-active-conflict');
  assert.equal(conflict.lease.owner, ids[2].peerId);

  // 3. Worker C renews before expiry (issuedAt 1400, new expiresAt 2000)
  const ren = await coordA.renewLease({
    jobId: 'job-1',
    shardId: 'layer-1',
    workerId: ids[2].peerId,
    leaseEpoch: 1,
    ttlMs: 600,
    issuedAt: 1400
  });
  assert.equal(ren.applied, true);
  assert.equal(ren.lease.expiresAt, 2000);

  // 4. After expiry (issuedAt 2000 >= 2000), Worker B takes over at epoch 2
  const takeOver = await coordA.acquireLease({
    jobId: 'job-1',
    shardId: 'layer-1',
    workerId: ids[1].peerId,
    leaseEpoch: 2,
    modelHash,
    ttlMs: 500,
    issuedAt: 2000
  });
  assert.equal(takeOver.applied, true);
  assert.equal(takeOver.reason, 'reassigned');
  assert.equal(takeOver.lease.owner, ids[1].peerId);
  assert.equal(takeOver.lease.epoch, 2);

  // 5. Stale Worker C completion at epoch 1 is rejected; Worker B completion at epoch 2 succeeds
  const staleComplete = await coordA.completeLease({
    jobId: 'job-1',
    shardId: 'layer-1',
    workerId: ids[2].peerId,
    leaseEpoch: 1,
    resultHash
  });
  assert.equal(staleComplete.applied, false);
  assert.equal(staleComplete.reason, 'stale-epoch');

  const okComplete = await coordA.completeLease({
    jobId: 'job-1',
    shardId: 'layer-1',
    workerId: ids[1].peerId,
    leaseEpoch: 2,
    resultHash
  });
  assert.equal(okComplete.applied, true);
  assert.equal(okComplete.lease.status, 'completed');

  // 6. Once completed, re-acquisition is rejected
  const afterDone = await coordA.acquireLease({
    jobId: 'job-1',
    shardId: 'layer-1',
    workerId: ids[2].peerId,
    leaseEpoch: 3,
    modelHash,
    ttlMs: 500,
    issuedAt: 5000
  });
  assert.equal(afterDone.applied, false);
  assert.equal(afterDone.reason, 'lease-already-completed');

  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(coordA.snapshot(), coordB.snapshot());
});

test('Leader crash failover over authenticated PeerLab quorum revokes and reassigns shard lease', async (t) => {
  const {ids, nodes, links} = await setupAuthenticatedCluster(t, 'lease-failover');
  const coordA = new ComputeLeaseCoordinator({node: nodes[0].node});
  const coordB = new ComputeLeaseCoordinator({node: nodes[1].node});
  const coordC = new ComputeLeaseCoordinator({node: nodes[2].node});
  const modelHash = 'c'.repeat(64);
  const resultHash = 'd'.repeat(64);

  const acq = await coordA.acquireLease({
    jobId: 'job-failover',
    shardId: 'layer-0',
    workerId: ids[2].peerId,
    leaseEpoch: 1,
    modelHash,
    ttlMs: 5000,
    issuedAt: 100
  });
  assert.equal(acq.applied, true);
  await new Promise((r) => setTimeout(r, 30));

  // Crash Leader A by closing its PeerLab links
  for (const l of links) {
    if (l.i === 0 || l.j === 0) {
      l.peerA.close();
      l.peerB.close();
    }
  }
  nodes[0].bridge.detachAll();
  await new Promise((r) => setTimeout(r, 20));

  // Node B fails over, revokes Worker C's epoch-1 lease, reassigns to Node B at epoch 2, and completes it
  const rev = await coordB.revokeLease({
    jobId: 'job-failover',
    shardId: 'layer-0',
    workerId: ids[2].peerId,
    leaseEpoch: 1,
    reason: 'worker-unresponsive'
  });
  assert.equal(rev.applied, true);
  assert.equal(rev.lease.status, 'revoked');

  const reassign = await coordB.acquireLease({
    jobId: 'job-failover',
    shardId: 'layer-0',
    workerId: ids[1].peerId,
    leaseEpoch: 2,
    modelHash,
    ttlMs: 5000,
    issuedAt: 200
  });
  assert.equal(reassign.applied, true);
  assert.equal(reassign.reason, 'reassigned');

  const comp = await coordB.completeLease({
    jobId: 'job-failover',
    shardId: 'layer-0',
    workerId: ids[1].peerId,
    leaseEpoch: 2,
    resultHash
  });
  assert.equal(comp.applied, true);
  assert.equal(comp.lease.status, 'completed');

  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(coordB.snapshot(), coordC.snapshot());
});

test('validateLeaseCommand and applyLeaseLog reject invalid/prototype-polluting payloads', () => {
  assert.throws(() => validateLeaseCommand(null), /object/);
  assert.throws(() => validateLeaseCommand({op: 'RUN_SHELL'}), /Unsupported/);
  assert.throws(
    () =>
      validateLeaseCommand(
        JSON.parse(
          '{"op":"LEASE_ACQUIRE","jobId":"j","shardId":"s","workerId":"w","leaseEpoch":1,"modelHash":"aaaaaaaaaaaaaaaa","ttlMs":100,"issuedAt":1,"__proto__":{}}'
        )
      ),
    /Forbidden/
  );
  const {outcomes} = applyLeaseLog([{slot: 0, isNoOp: false, value: {op: 'BAD'}}]);
  assert.equal(outcomes.get(0).reason, 'invalid-lease-command');
});
