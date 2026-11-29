# Architecture v0.1 — candidate target; partial P1 lab implementation

```mermaid
flowchart TD
 U[Local UI and identity] --> S[Local social and storage]
 U --> C[Per-request coordinator]
 S --> N[Authenticated peer transport]
 C --> N
 N <--> P[Peer overlay and optional relays]
 P <--> W[Consenting worker nodes]
 W --> G[Bounded model runtime]
```

## Components and interfaces
- Identity: local keys, signed versioned profile/name records, recovery and revocation. Names may collide; a public-key fingerprint is canonical. Never equate a signature with trustworthiness.
- Transport/discovery: WebRTC data channels; candidate libp2p overlay/DHT; explicit signaling, bootstrap, relays and reachability. Browser peers may be DHT clients, not durable routers. Cold start needs known reachable contact or out-of-band discovery. Optional user/community-operated infrastructure is not the same as no infrastructure.
- Storage/social: local IndexedDB/OPFS candidate, signed metadata and encrypted content, bounded replication and TTL. Access control, conflict resolution, offline delivery and deletion semantics must be specified. Browser quota and eviction are constraints.
- Compute: separate consent/resource manager and worker sandbox. WebGPU candidate. Workers cache verified weights; a per-request scheduler assigns versioned leases based on measured availability. Model weights and activations move across explicit trust boundaries.
- Inference: begin with single-device reference then two-device layer partition. Tensor sharding is an experiment; autoregressive dependencies and network barriers limit parallelism. Use bounded timeouts, backpressure, retries and explicit failure. Coordinator loss may terminate a request initially. No claim of confidential computation across untrusted workers.
- Distribution: application origin/secure context, versioned artifact hashes, model licensing, bootstrap and updates require explicit plan. Native peers/relays are a candidate if browser-only constraints fail.

## Dependency policy
Treat each subsystem as a versioned contract, with explicit capabilities, errors and compatibility. No product stack is selected yet. Evaluate Pooled as reference or potential reuse only after licence and code review. Compare a fresh implementation, layer sharding and tensor sharding on identical workloads. See [protocol draft](../protocols/CONTRACTS.md) and [ADRs](../decisions/0001-foundation.md).

## Genesis DNA and adaptive peer CDN (proposed)
Separate immutable network lineage, signed versioned artifact manifests, mutable expiring reachability, and private encrypted user data. Eligible peers serve verified chunks under explicit budgets. Select redundant caches by measured RTT and capacity; no fixed Genesis runtime dependency. See ADR-0005 for continuity conditions and experiments G3–G5.

## Implemented laboratory boundary (PR #28, merged dfdbdb9)
R2–R8 demonstrate pinned release retrieval, fresh browser return through an independently supplied live contact, automatic one-shot mailbox signaling, preflight fallback and signed public hint discovery via authenticated neighbors. A mailbox is a temporary signaling dependency, not a decentralized directory; route hints never grant authorization. DNA persistence is origin-local and bounded; no durable user-key recovery. Candidate target diagram remains a design, not deployed social/compute infrastructure. See P1 execution status and ADR-0006.

R9 and SR-01/02 are merged laboratory increments (#29/#30). SR-03 adds a candidate independent local provider policy over signed route hints, separating route ownership from provider identity approval. It does not remove bootstrap trust or external HTTPS reachability requirements. See ../experiments/P1-PROVIDER-TRUST.md; unit and Chromium bridge lab tests passed, production review remains open.

SR-03 merged #31. SR-04a proposed origin-local capability replay storage uses atomic IndexedDB reservations with independent scope and explicit provisioning. It is not durable identity, distributed consensus, cross-origin storage or rollback-proof revocation. See ../experiments/P1-PERSISTENT-REPLAY.md.

SR-04a merged #32; SR-04b candidate adds origin-local route sequence/withdrawal high-water marks with optional discovery and acquisition integration. No global revocation, cross-origin state or durable publisher identity. See ../experiments/P1-PERSISTENT-ROUTES.md.

SR-04b verified and merged #33. SR-05a proposes bilateral signed availability reports and deterministic route intersection over an independently authorized control path. No new mandatory operator service, but report delivery is an explicit dependency; no automatic retry or cold-start guarantee. See ../experiments/P1-COORDINATED-FAILOVER.md.

SR-05a verified and merged #34. SR-05b candidate coordinates fresh attempts via signed outcomes exchanged through an independently authorized control path. Separate candidate PeerLab per attempt; only both matching ready reports allow local return. Does not guarantee atomic agreement or recover loss of the control path; no mandatory new central service. See ../experiments/P1-FRESH-ATTEMPT-RETRY.md.

SR-05b merged #35. SR-06a candidate hardens local recovery boundaries with live-time checks and current independently supplied revocation/consent, without changing portable public recovery format. Fresh identity is not durable identity recovery. See ../experiments/P1-RECOVERY-FRESHNESS.md.

SR-06a merged #36. SR-07a introduces optional restricted contact/route disclosure by independently configured local recipient policy; separate authentication from authorization to learn metadata. Explicit withdrawal is local and per-link, not remote erasure. Existing lab default remains unrestricted under earlier consent rules. See ../experiments/P1-METADATA-DISCLOSURE.md.

Current evidence checkpoint: SR-07a final head b52e270 passed 120/120 and all six workflows including four-tab Chromium 45985353042; merged #37 (76a9bea). see ../planning/P1-EXECUTION-STATUS.md for authoritative current status. No production policy adoption or anonymity guarantee.

SR-07b candidate adds default node-lifetime inbound budgets independent of link churn, covering shared discovery dispatch and retaining bounded fingerprint counters; existing transport/subsystem caps remain. Local policy may tighten only. No global admission service or production fairness/identity assurance; quota exhaustion can deny legitimate work. See ../experiments/P1-DISCOVERY-RESOURCE-BUDGET.md.

SR-07b final 126/126, six workflows and dedicated four-tab resource experiment 45989294268 passed; merged #38. Admission design review (../security/P1-ADMISSION-REVIEW.md) recommends opt-in independently pinned local admission as next experiment; not a production decision.

SR-07c candidate binds discovery admission to verified transport fingerprints and independent local policy. Local authorization occurs after signed signaling, so transport establishment costs remain outside this protection. No new central service or wire format. See ../experiments/P1-PINNED-ADMISSION.md.

SR-07c final 131/131 and six workflows passed on 9a504cb; dedicated Chromium 45996512388 passed, merged #39. SR-07d optional rate and disjoint class reservations implemented as candidate; preserves hard lifetime limits; final 138/138 transport and six workflows including Chromium 45997918381 passed; merged #40. P1-09a nonextractable same-origin key persistence candidate implemented in separate IndexedDB slot; see ../experiments/P1-IDENTITY-PERSISTENCE-DESIGN.md. Final identity 22/22 and integration 146/146 (includes identity), six workflows and actual IndexedDB Chromium 46001513537 passed; merged #41. P1-09b independent root/device delegation candidate implemented in ../experiments/P1-IDENTITY-DELEGATION-DESIGN.md, initial 30/30 identity and 154/154 integration, six workflows passed, dedicated Chromium pending; no transport identity replacement or revocation ledger. P1-09c.1 local durable signed withdrawal/rotation proposed in ../experiments/P1-DEVICE-REVOCATION-DESIGN.md. See ../experiments/P1-FAIRNESS-REVIEW.md.

P1-09b dedicated Chromium failed test harness seq reference, corrected; upstream #42 retry pending. P1-09c.1 dependent candidate adds local persistent signed device authorization/withdrawal high-water ledger scoped to independently pinned root/verifier; exact-current check in optional ledger-enabled proof API. No global authority, network revocation propagation or transport trust integration. See ../experiments/P1-DEVICE-REVOCATION-DESIGN.md.

## Current evidence checkpoint — 2026-11-27
P1-09b final exact head 379912146afb8ed2beedbb6e7bafa70981e60bfb: 30/30 identity (46005335202), 154/154 integration including identity (46005335162), all six workflows and dedicated four-context Chromium 46005335201 passed; merged #42 (70f5d8b). Prior harness failure 46004815679 retained. P1-09c.1 final head b7e8546e1a7cede7e670fdcc720da433c191304a passed 38/38 identity (46013631715), 162/162 integration including identity (46013631713), all six workflows and dedicated real IndexedDB Chromium 46013631751; merged #43 (86f998c). No independent acceptance, global revocation, actual device migration, root-loss recovery, or transport enforcement. Physical C2–C7 deferred; P1 gate remains open.

P1-09c.1 final head b7e8546e1a7cede7e670fdcc720da433c191304a passed 38/38 identity (46013631715), 162/162 integration including identity (46013631713), all six workflows and dedicated real IndexedDB Chromium 46013631751; merged #43 (86f998c). P1-09d candidate: root-signed scoped names and bounded volatile collision table, eight new unit cases and dedicated Chromium name exchange added; exact-head CI pending. No global name uniqueness, durable name history, discovery propagation or name-based transport authorization. See ../experiments/P1-SCOPED-NAMES.md for exact limits and acceptance. No independent acceptance, global revocation, actual device migration, root-loss recovery, or transport enforcement. Physical C2–C7 deferred; P1 gate remains open.

## Evidence checkpoint — 2026-11-29
P1-09d exact head d2fccb25ff08c70388137d500522b5e7d6171922 passed 46/46 identity (46260173692), 170/170 integration (46260173755), six workflows and dedicated Chromium 46260173816; merged #44 (d07bcc1) after explicit owner authorization. Prior browser coverage omission at 00ee2db corrected baa426c. P1-09e.1 final reconciliation head ff18c587cb39c1b4c5515aabcdb5717524970903 passed 53/53 identity (46265883384), 177/177 integration (46265883376), six workflows and actual Chromium transport cases 46265883432 and 46265883369; merged #45 (db60682) under owner authorization. No independent acceptance, global revocation, name-based trust, physical migration, root-loss recovery or production acceptance. Physical C2–C7 deferred; P1 gate open.

## Live authorization checkpoint — 2026-11-29
P1-09e.1 final reconciliation head ff18c587cb39c1b4c5515aabcdb5717524970903 passed 53/53 identity (46265883384), 177/177 integration (46265883376), six workflows and actual Chromium transport cases 46265883432 and 46265883369; merged #45 (db60682) under owner authorization. P1-09e.2 final head 4d4e2b1d21b19298f09def23e2664a09c4c5dacf passed 60/60 identity (46271842472), 184/184 integration (46271842495), six workflows and two visible Chromium idle withdrawal cases (46271842402 / 46271842382; local 203/203 ms, remote 205/204 ms, one physical host); merged #46 (e9d60ef) under owner authorization. No per-frame enforcement, instantaneous or global revocation, durable name history, production acceptance or independent review. Browser throttling, suspension, uncancellable storage work and explicit API check concurrency remain limitations; physical C2–C7 deferred, P1 gate open.

## Inbound authorization checkpoint — 2026-11-29
P1-09e.2 final head 4d4e2b1d21b19298f09def23e2664a09c4c5dacf passed 60/60 identity (46271842472), 184/184 integration (46271842495), six workflows and two visible Chromium idle withdrawal cases (46271842402 / 46271842382; local 203/203 ms, remote 205/204 ms, one physical host); merged #46 (e9d60ef) under owner authorization. P1-09e.3a final head be46a03b9eb25aa2b629f76f57ed995fd539356a passed 60/60 identity (46276443660), 192/192 integration (46276443650), all six workflows and actual Chromium incoming authorization cases 46276443635 / 46276443676; merged #47 (7832879) under owner authorization. Authorized ping RTT 2.1/1.8 ms, single physical host, no comparative benchmark. No outbound per-frame gate, HELLO authorization gate, automatic global propagation, instantaneous revocation or atomicity with downstream asynchronous work. Other checks may overlap the ingress gate, browser suspension delays checks, storage calls cannot be cancelled. No independent acceptance, production performance claim or physical C2–C7; P1 remains open.

## Outbound authorization checkpoint — 2026-11-29
P1-09e.3a final head be46a03b9eb25aa2b629f76f57ed995fd539356a passed 60/60 identity (46276443660), 192/192 integration (46276443650), all six workflows and actual Chromium incoming authorization cases 46276443635 / 46276443676; merged #47 (7832879) under owner authorization. Authorized ping RTT 2.1/1.8 ms, single physical host, no comparative benchmark. P1-09e.3b final head dcdbf07e22ec044ef2ab2c4ee7249a489c8bf8c3 passed 60/60 identity (46278071634), 201/201 integration (46278071614), all six workflows and two actual Chromium outbound withdrawal cases (46278071635 / 46278071681; authorized RTT 2.0/1.6 ms); merged #48 (f42f17f) under owner authorization. No HELLO gate, globally instantaneous revocation, atomicity with downstream side effects, cancellation of already submitted storage work, or guaranteed latency. Separate inbound/outbound/monitor/API checks may overlap. No independent acceptance, comparative overhead benchmark or physical C2–C7; P1 remains open.

## Authorization benchmark checkpoint — 2026-11-29
P1-09e.3b final head dcdbf07e22ec044ef2ab2c4ee7249a489c8bf8c3 passed 60/60 identity (46278071634), 201/201 integration (46278071614), all six workflows and two actual Chromium outbound withdrawal cases (46278071635 / 46278071681; authorized RTT 2.0/1.6 ms); merged #48 (f42f17f) under owner authorization. P1-09e.4 candidate: controlled one-sided gate overhead experiment comparing boundary-only, inbound, outbound and both gates in real Chromium/WebRTC/IndexedDB; two reversed-order repeats, 5 warm-ups and 20 measured pings per direction/config/repeat, 320 measured pings per harness, raw RTT and ledger check elapsed samples, exact expected check counts. CI and benchmark results pending. Single physical host, sequential synthetic ping workload, no WAN, CPU/energy, memory, concurrent-session or throughput saturation benchmark. No production defaults, independent acceptance, global/instant revocation or physical C2–C7; P1 open.
