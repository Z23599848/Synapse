# ADR-0007: Basic Paxos and Multi-Paxos consensus subsystem (proposed candidate)

Status: Proposed candidate, not accepted. Date: 2026-12-09. Refs #91, #14 (CMP-002), #18 (AI-004), #10 (STO-002), #19 (SEC-001), #20 (SEC-002), #21 (EVAL-001).

## Context
Synapse coordinates distributed state in laboratory prototypes across peer-to-peer WebRTC links (such as compute job leases, shard assignments, and bounded replication metadata) without mandatory always-on operator servers. Existing P1/P2 modules (`src/identity/`, `src/discovery/`, `src/transport/`) intentionally avoided distributed consensus and persisted only origin-local state (`P1-PERSISTENT-REPLAY`, `P1-PERSISTENT-ROUTES`). When multiple cooperating peers must agree on an ordered sequence of decisions despite crash failures, message loss, reordering, or network partitions, a formally grounded crash-fault-tolerant (CFT) consensus protocol is required.

## Decision (proposed)
Implement Lamport's **Basic (Single-Decree) Paxos** and **Multi-Paxos** replicated ordered log in `src/consensus/` (`ballot.mjs`, `wire.mjs`, `storage.mjs`, `paxos.mjs`) with zero external dependencies:

1. **Ballot total order & canonical values**: Every proposal ballot is `(round, proposerId)` ordered lexicographically (`round` integer first, then `proposerId`). Proposal values are canonicalized as key-sorted finite JSON rejecting `undefined`, non-finite numbers, circular references, and prototype-pollution keys.
2. **Basic Paxos (single slot)**:
   - Phase 1a/1b (`PREPARE` / `PROMISE`): Acceptors reject lower or equal ballots with `NACK(highestBallot)` and persist `promisedBallot` before emitting `PROMISE(acceptedBallot, acceptedValue)`.
   - Phase 2a/2b (`ACCEPT` / `ACCEPTED`): Proposers MUST adopt the `acceptedValue` with the highest `acceptedBallot` observed in the Phase 1b quorum (falling back to their own candidate value only when no acceptor in the quorum has accepted any value). Acceptors persist `promisedBallot`, `acceptedBallot`, and `acceptedValue` before emitting `ACCEPTED`.
   - Learners decide a value once a strict majority `floor(N / 2) + 1` of distinct members emit `ACCEPTED` for the same `(ballot, value)`, and assert safety (no conflicting decision for the same slot).
3. **Multi-Paxos (replicated ordered log)**:
   - Phase 1 leader election (`electLeader`) issues a cluster `PREPARE(fromSlot, ballot, multi: true)`, gathers a quorum of `PROMISE` responses containing previously accepted unsettled slots, and drives Phase 2 recovery (`ACCEPT`/`ACCEPTED`) for all accepted values and `NO_OP` gap entries before accepting new proposals.
   - Steady-state leader proposals execute Phase 2 directly in **1 RTT** without repeating Phase 1 unless preempted by a higher-ballot `NACK`.
   - Lagging or recovering peers catch up via `SYNC_REQUEST` / `DECIDE` exchange.
4. **Fail-closed wire contract (`synapse.paxos.v1`)**:
   - Bounded frame size (`<= 4096` bytes UTF-8, matching `LabChannel` `LIMITS.frame`), bounded value size (`<= 1024` bytes), bounded slot index (`0..255`), strict allowlisted schema per message type, pinned `clusterId`, and pinned `allowedPeers` sender validation.
5. **Durable acceptor persistence**:
   - Synchronous `createMemoryAcceptorStore` (supporting deep snapshot/restore for crash-restart tests) and optional browser `createIndexedDBAcceptorStore` (`durability: 'strict'`). Snapshot restore validates bounded size, exact structure, unique slot records, accepted/promise ballot consistency and values before atomically replacing in-memory state.

## Alternatives considered
- **Raft**: Comparable CFT guarantees and log-centric leader election, but requires explicit randomized election timers and log-matching checks; Basic Paxos + Multi-Paxos keeps single-decree consensus composable as a standalone primitive and aligns directly with Lamport's Phase 1/2 invariants.
- **CRDTs / gossip**: Suitable for eventually consistent metadata (e.g. route hints), not for mutually exclusive ordered state such as single-owner compute leases.
- **Byzantine Fault Tolerant (PBFT / HotStuff)**: Tolerates malicious equivocating nodes up to `f < N/3`, at higher message complexity (`O(N^2)` / quorum certificates) and signature overhead. Deferred unless untrusted multi-party consensus is explicitly required.

## Trust boundary and residual risks
- **CFT only (not BFT)**: Safety and liveness assume at most `f < N/2` crash/omission/partition faults among a **closed, pinned** membership set. A compromised or Byzantine insider in `allowedPeers` that equivocates (e.g. sends conflicting `ACCEPTED` or `DECIDE` frames) is outside the CFT threat model; production use must pair transport authentication (`PeerLab` / signed identities) with explicit membership governance.
- **FLP liveness caveat**: Concurrent dueling proposers can livelock in worst-case asynchronous schedules; bounded jittered backoff and steady-state Multi-Paxos leadership mitigate livelock in practice without guaranteeing bounded time under unbounded asynchrony.
- **Static membership**: Dynamic cluster reconfiguration (adding/removing voters) is out of scope for this candidate.

## Verification criteria
- Deterministic discrete-event unit & fault-injection suite (`tests/consensus.test.mjs`): Basic Paxos happy path, dueling proposers, Phase 2a highest-ballot adoption invariant, crash/partition tolerance (`f < N/2` pass, `> f` fail closed), durable acceptor crash/restart, Multi-Paxos 1-RTT steady state, leader crash/failover with partial acceptance, `NO_OP` gap recovery, wire/security rejection, and seeded chaos property tests with zero safety violations.
- Real 3-tab headless Chromium `RTCPeerConnection` + `RTCDataChannel` quorum smoke test (`tests/browser/paxos-webrtc-smoke.mjs`) verifying 3/3 commit, 2/3 leader failover, and 1/3 sub-quorum fail-closed rejection.
