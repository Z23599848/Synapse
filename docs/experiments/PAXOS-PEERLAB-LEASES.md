# Paxos authenticated PeerLab transport, IndexedDB durability, and compute leases (#93)

Proposed candidate stacked on PR #92 (`engineering/paxos-consensus`) exact head `ee353ae42f0c7ac7a8c3f7c73caa7b2092c0fc69`. Refs #91, #14 (`CMP-002`), #18 (`AI-004`), #19 (`SEC-001`), #20 (`SEC-002`), #21 (`EVAL-001`), and [ADR-0007](../decisions/0007-paxos-consensus.md). No production integration or gate closure.

## Scope
- `src/consensus/peerlab-bridge.mjs`: `PeerLabConsensusBridge` binds `MultiPaxosNode` onto authenticated P-256 `PeerLab` / `LabChannel` links via `authenticatedPeerBinding(link)` and `sendDiscovery`/`setDiscoveryHandler` without modifying `src/transport/session.mjs`. Rejects unauthenticated links, duplicate attachments, `> 3000` byte payloads, and spoofed senders (`decoded.from !== authenticatedRemoteId`).
- `src/consensus/lease-coordinator.mjs`: `ComputeLeaseCoordinator` deterministic replicated state machine over `MultiPaxosNode.committedLog()`, enforcing mutual exclusion per `(jobId, shardId)`, monotonic `leaseEpoch`, renewal, expiry takeover, revocation, and completion with `resultHash`.
- `lab/paxos-peerlab/` + `tests/browser/paxos-peerlab-smoke.mjs`: real 3-tab Chromium P-256 `PeerLab` WebRTC mesh with strict IndexedDB acceptor persistence (`createIndexedDBAcceptorStore`).

## Verification commands
```sh
python tools/validate_foundation.py
npm test
npm run test:consensus
npm run test:browser:paxos-peerlab
```

## Local results (Node v22.15.1, Chrome/158.0.8127.37)
- `python tools/validate_foundation.py`: `20` requirements, `22` work items, `4` negative checks passed.
- `tests/consensus-leases.test.mjs`: `6/6` passed (3-peer authenticated `PeerLab` Multi-Paxos quorum, anti-spoofing rejection, unauthenticated/oversize rejections, lease mutual exclusion/renewal/expiry failover, leader crash failover, and schema validation).
- `npm.cmd test`: `251/251` passed (`0` failed).
- `tests/browser/paxos-peerlab-smoke.mjs`: `3/3` scenarios passed (`authenticatedLeaseQuorum`: `96.52 ms`, `lease-active-conflict` rejected; `failoverAndReassign2of3`: `304.52 ms`, 5 slots, `completed`, `spoofRejectedTotal: 0`; `indexedDbReloadDurability`: persisted round `2`, `5` accepted entries survived full `Page.reload`, stale round-1 `PREPARE` rejected with `NACK`).

## CI results (`ubuntu-26.04`, Node `v24.22.3`, `Chrome/158.0.8127.88`)
- Code head `9e1872123095dc3475dc94d6fcf1118bd45d9697` (PR #94 merge test `70633df`): run `48207162161` / job `147973854998` passed in 13s (`validate_foundation.py` passed, `18/18` consensus + lease unit tests, and `3/3` authenticated `PeerLab` + IndexedDB reload browser scenarios with `authenticatedLeaseQuorum: 25.46 ms`, `failoverAndReassign2of3: 200.85 ms`, `persistedRound: 2`, `acceptedCount: 5`).
- See [Paxos PeerLab verification run](../evaluation/runs/PAXOS-PEERLAB-20261209-ci.md) for full run evidence.

Limitations: CFT within closed pinned membership only (not BFT against compromised insiders), single-host Chromium tabs in browser test, and no production runtime wiring. Independent review and owner-authorized merge required.
