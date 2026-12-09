import test from 'node:test';
import assert from 'node:assert/strict';
import {createIdentity} from '../../src/identity/identity.mjs';
import {PeerLab} from '../../src/transport/session.mjs';
import {MultiPaxosNode} from '../../src/consensus/paxos.mjs';
import {ComputeLeaseCoordinator} from '../../src/consensus/lease-coordinator.mjs';
import {
  assertAuthorizedWorkerLease,
  AuthenticatedShardMux,
  decodeLeasedActivation,
  encodeLeasedActivation,
  LEASED_SHARD_PROTOCOL,
  MAX_LEASED_FRAME_BYTES,
  runWithAuthorizedWorkerLease,
  sha256LogitsHex
} from './leased-shard.mjs';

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

test('encodeLeasedActivation and decodeLeasedActivation enforce strict schema and bounds', () => {
  const wire = encodeLeasedActivation({
    jobId: 'job-1',
    shardId: 'layer-1',
    leaseEpoch: 2,
    from: 'worker-b',
    stage: 'hidden-in',
    pos: 1,
    hidden: Float32Array.from([0.1, 0.2, -0.3, 0.4, -0.5, 0.6, 0.7, -0.8])
  });
  const dec = decodeLeasedActivation(wire, {
    expectedJobId: 'job-1',
    expectedShardId: 'layer-1',
    expectedEpoch: 2,
    expectedFrom: 'worker-b',
    expectedStage: 'hidden-in',
    expectedPos: 1
  });
  assert.equal(dec.leaseEpoch, 2);
  assert.equal(dec.hidden.length, 8);

  assert.throws(() => decodeLeasedActivation(wire, {expectedEpoch: 1}), /leaseEpoch mismatch/);
  assert.throws(() => decodeLeasedActivation(wire, {expectedFrom: 'worker-c'}), /from sender mismatch/);
  assert.throws(() => decodeLeasedActivation(wire, {expectedPos: 0}), /pos mismatch/);
  assert.throws(() => decodeLeasedActivation('x'.repeat(MAX_LEASED_FRAME_BYTES + 1)), /MAX_LEASED_FRAME_BYTES/);
  assert.throws(
    () =>
      decodeLeasedActivation(
        JSON.stringify({
          v: LEASED_SHARD_PROTOCOL,
          jobId: 'job-1',
          shardId: 'layer-1',
          leaseEpoch: 1,
          from: 'worker-b',
          stage: 'hidden-in',
          pos: 0,
          hidden: [0, 1, 2, 3, 4, 5, 6, null]
        })
      ),
    /Non-finite/
  );
});

test('AuthenticatedShardMux multiplexes Paxos and leased activations while rejecting spoofs and bad protocols', async (t) => {
  const ids = await Promise.all([createIdentity(), createIdentity(), createIdentity()]);
  const members = ids.map((i) => i.peerId);
  const clusterId = 'mux-cluster';

  const activations = [];
  const peers = ids.map((id, idx) => {
    let nodeRef;
    const mux = new AuthenticatedShardMux({
      clusterId,
      localPeerId: id.peerId,
      members,
      onPaxosFrame: (w) => nodeRef?.receive(w),
      onActivationFrame: (frame, from) => activations.push({idx, frame, from})
    });
    const node = new MultiPaxosNode({
      clusterId,
      nodeId: id.peerId,
      members,
      roundTimeoutMs: 120,
      maxRetries: 4,
      send: (target, w) => mux.send(target, w)
    });
    nodeRef = node;
    const coordinator = new ComputeLeaseCoordinator({node});
    return {id, mux, node, coordinator};
  });

  for (const [i, j] of [
    [0, 1],
    [0, 2],
    [1, 2]
  ]) {
    const {peerA, peerB} = await connectPair(t, ids[i], ids[j]);
    peers[i].mux.attach(peerA.protocol);
    peers[j].mux.attach(peerB.protocol);
  }

  // Before lease exists: worker B MUST be refused
  assert.throws(
    () => assertAuthorizedWorkerLease(peers[1].coordinator, {jobId: 'job-1', shardId: 'layer-1', workerId: ids[1].peerId, leaseEpoch: 1}),
    /lease-not-authorized/
  );

  // Host A acquires epoch 1 for Worker B
  await peers[0].coordinator.acquireLease({
    jobId: 'job-1',
    shardId: 'layer-1',
    workerId: ids[1].peerId,
    leaseEpoch: 1,
    modelHash: 'a'.repeat(64),
    ttlMs: 5000,
    issuedAt: 100
  });
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(
    assertAuthorizedWorkerLease(peers[1].coordinator, {jobId: 'job-1', shardId: 'layer-1', workerId: ids[1].peerId, leaseEpoch: 1}).authorized,
    true
  );
  assert.throws(
    () => assertAuthorizedWorkerLease(peers[2].coordinator, {jobId: 'job-1', shardId: 'layer-1', workerId: ids[2].peerId, leaseEpoch: 1}),
    /lease-owner-mismatch/
  );

  // Valid activation frame delivered over same authenticated PeerLab link
  const actWire = encodeLeasedActivation({
    jobId: 'job-1',
    shardId: 'layer-1',
    leaseEpoch: 1,
    from: ids[0].peerId,
    stage: 'hidden-in',
    pos: 0,
    hidden: [1, 2, 3, 4, 5, 6, 7, 8]
  });
  assert.equal(peers[0].mux.send(ids[1].peerId, actWire), true);

  // Spoofed activation frame sent by peer 0 claiming from === peer 2 MUST be rejected on peer 1
  const spoofWire = encodeLeasedActivation({
    jobId: 'job-1',
    shardId: 'layer-1',
    leaseEpoch: 1,
    from: ids[2].peerId,
    stage: 'hidden-in',
    pos: 0,
    hidden: [1, 2, 3, 4, 5, 6, 7, 8]
  });
  peers[0].mux.send(ids[1].peerId, spoofWire);

  // Unknown protocol version MUST be rejected without killing the LabChannel
  peers[0].mux.send(ids[1].peerId, JSON.stringify({v: 'evil.v9', payload: 1}));

  await new Promise((r) => setTimeout(r, 30));
  assert.equal(activations.length, 1);
  assert.equal(activations[0].from, ids[0].peerId);
  assert.equal(peers[1].mux.stats().spoofRejected, 1);
  assert.equal(peers[1].mux.stats().unknownProtocolRejected, 1);
  assert.equal(peers[1].mux.isAttached(ids[0].peerId), true);

  // Revoke epoch 1 & reassign to Worker C at epoch 2
  await peers[0].coordinator.revokeLease({
    jobId: 'job-1',
    shardId: 'layer-1',
    workerId: ids[1].peerId,
    leaseEpoch: 1,
    reason: 'worker-crash'
  });
  await peers[0].coordinator.acquireLease({
    jobId: 'job-1',
    shardId: 'layer-1',
    workerId: ids[2].peerId,
    leaseEpoch: 2,
    modelHash: 'a'.repeat(64),
    ttlMs: 5000,
    issuedAt: 200
  });
  await new Promise((r) => setTimeout(r, 30));

  assert.throws(
    () => assertAuthorizedWorkerLease(peers[1].coordinator, {jobId: 'job-1', shardId: 'layer-1', workerId: ids[1].peerId, leaseEpoch: 1}),
    /lease-not-active|lease-owner-mismatch/
  );
  assert.equal(
    assertAuthorizedWorkerLease(peers[2].coordinator, {jobId: 'job-1', shardId: 'layer-1', workerId: ids[2].peerId, leaseEpoch: 2}).authorized,
    true
  );
});

test('sha256LogitsHex computes deterministic 64-char hex digest', async () => {
  const h1 = await sha256LogitsHex([[0.1, 0.2], [0.3, 0.4]]);
  const h2 = await sha256LogitsHex([[0.1, 0.2], [0.3, 0.4]]);
  assert.match(h1, /^[a-f0-9]{64}$/);
  assert.equal(h1, h2);
});

test('worker discards an in-flight result when its lease is revoked before publish', async () => {
  const lease = {status: 'active', owner: 'worker-b', epoch: 3};
  const coordinator = {getLease: () => ({...lease})};
  const leaseArgs = {jobId: 'job-1', shardId: 'layer-1', workerId: 'worker-b', leaseEpoch: 3};
  let releaseCompute;
  let published = false;
  const result = runWithAuthorizedWorkerLease(
    coordinator,
    leaseArgs,
    () => new Promise((resolve) => { releaseCompute = resolve; })
  ).then(() => { published = true; });

  lease.status = 'revoked';
  releaseCompute({stale: true});
  await assert.rejects(result, /lease-not-active:revoked/);
  assert.equal(published, false);
});
