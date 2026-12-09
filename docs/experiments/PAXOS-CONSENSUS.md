# Paxos consensus experiment (#91)

Proposed candidate subsystem on `engineering/paxos-consensus` targeting `main` per [ADR-0007](../decisions/0007-paxos-consensus.md). Refs #14 (`CMP-002`), #18 (`AI-004`), #10 (`STO-002`), #19 (`SEC-001`), #20 (`SEC-002`), #21 (`EVAL-001`). No production integration or gate closure.

## Implementation
- `src/consensus/ballot.mjs`: `(round, proposerId)` ballot total ordering, `NO_OP` gap sentinel, and canonical key-sorted finite JSON serialization.
- `src/consensus/wire.mjs`: fail-closed `synapse.paxos.v1` wire framing (`<= 4096` bytes UTF-8, `<= 1024` byte values, bounded slots `0..255`, exact schema per message type, pinned `clusterId` and `allowedPeers`).
- `src/consensus/storage.mjs`: synchronous `createMemoryAcceptorStore` (with snapshot/restore for crash-restart verification) and optional browser `createIndexedDBAcceptorStore` (`durability: 'strict'`). Restore validates snapshot structure, unique bounded slots, ballot consistency, bounded values, and total size before replacing in-memory state.
- `src/consensus/paxos.mjs`: `BasicPaxosNode` (single-decree Phase 1a/1b, Phase 2a/2b, NACK, Learner) and `MultiPaxosNode` (leader election, gap/`NO_OP` recovery, 1-RTT steady-state log commits, failover, and `SYNC_REQUEST`/`DECIDE` catch-up).
- `lab/paxos/`: 3-tab WebRTC `RTCDataChannel` Multi-Paxos quorum laboratory (`index.html`, `app.mjs`).

## Verification commands
```sh
python tools/validate_foundation.py
npm test
npm run test:consensus
npm run test:browser:paxos
```

## Local results (Node v22.15.1, Chrome/158.0.8127.37)
- `tests/consensus.test.mjs`: `12/12` passed (happy path, dueling proposers, Phase 2a highest-ballot adoption, `1/3` & `2/5` crash tolerance, `2/3` crash fail-closed, partition/heal, durable acceptor restart, Multi-Paxos 1-RTT steady state, leader failover with partial acceptance, `NO_OP` gap recovery + `SYNC_REQUEST`, wire/security rejections, and 35 seeded randomized chaos rounds with zero safety violations).
- `tests/browser/paxos-webrtc-smoke.mjs`: `3/3` real 3-tab WebRTC scenarios passed (`steadyState3of3`: `39.24 ms`, `leaderPrepareSent: 1`, `committedCount: 3`; `failover2of3`: `174.63 ms`, `newLeader: peer-b`, `committedCount: 4`; `subQuorum1of3FailClosed`: rejected with `no quorum`).

## CI results (`ubuntu-26.04`, Node `v24.22.3`, `Chrome/158.0.8127.88`)
- Code head `bcef830beae5f4b48594a1f4d12cc6ea2553f76f` (PR #92 merge test `906f84c`): all `7/7` PR workflows passed, including `Paxos consensus tests` (run `48202511963`, job `147958150737`: `validate_foundation.py` passed, `12/12` `tests/consensus.test.mjs`, and `3/3` `tests/browser/paxos-webrtc-smoke.mjs` with `steadyState3of3: 23.06 ms` / `failover2of3: 186.56 ms`).
- See [Paxos CI verification run](../evaluation/runs/PAXOS-20261209-ci.md) for all 7 run IDs.

Limitations: crash-fault tolerant (CFT) within closed pinned membership only (not BFT), static voter list, single-host Chromium tabs in browser test, and no production runtime wiring. Independent review and owner-authorized merge required.

## Storage restore follow-up — 2026-12-09

Code commit `d346b40ee9007bbc96ccfb84802b3cff947bc117` adds strict, atomic validation of persisted acceptor snapshots so malformed or inconsistent records fail closed without partially replacing live state. A regression case covers ballot inconsistency, duplicate slots, invalid leader-promise bounds, and preservation of the original state after rejected restores.

Local verification on Windows (Node `v22.15.1`, Python `3.13.6`, Chrome `158.0.8127.37`): `npm.cmd test` passed `246/246`; `python tools/validate_foundation.py` passed (`20` requirements, `22` work items, `4` negative checks); `npm.cmd run test:browser:paxos` passed all `3/3` three-tab WebRTC scenarios (steady state `57.95 ms`, failover `208.43 ms`, sub-quorum failed closed). Browser evidence is one physical host. Exact-head GitHub CI passed `7/7` workflows on `8d9a68e0fa7388348d650103f43e8ccdee9df513`. Independent review and owner-authorized merge remain pending.
