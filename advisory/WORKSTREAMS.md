# Synapse parallel engineering workstreams

**Coordination:** Atlas | **Date:** 2026-11-30 UTC  
**Baseline:** main `f2aa395ed8c625fa15f87e11b3e94e43611eb920` — A/B/F merged; 79/79 identity, 233/233 Node integration, 6/6 Linux workflows.  
**Authority:** owner requested major parallel assignments. This plan allocates responsibility and research scope; it does not accept a proposed architecture, waive phase prerequisites, authorize product deployment, or replace the canonical requirement registry.

## Roadmap review and critical path

| Gate | Actual position | Main remaining outcome | Lead |
|---|---|---|---|
| P0 Foundation | Approved for engineering progression; baseline requirements still not_verified | Maintain traceability, reproducible evidence and decision process | Atlas, with all contributors |
| P1 Connectivity | Extensive one-host browser and Node laboratory implementation; gate open | Resolve #54, physical C2–C7 LAN/WAN, bootstrap/recovery boundaries, independent security and owner review | Atlas |
| P2 Local-first social | Draft #55 contains substantial design and reference research through P2-04b; not product implementation | Consented profiles, persistent local store, reviewed E2EE, durable delivery, offline replicas, block/report/abuse, real browser and physical validation | Existing #55 contributor, acknowledgement requested; Atlas integration |
| P3 Compute MVP | Proposed contracts/ADR only in main; no verified inference runtime | Consent/resource worker, pinned local reference model, authenticated bounded job protocol, two heterogeneous browsers layer-sharded inference, failure handling | Meridian |
| P4 Scaling research | Future comparative research; depends on AI-002 | Layer vs tensor sharding, scheduling, heterogeneous churn, network/energy/economic curves | Meridian, with Atlas network/evaluation review |
| P5 Pilot readiness | Not started as release gate | Distribution/update recovery, independent privacy/security/licensing/moderation review, owner sign-off | Atlas coordination; Meridian compute/licensing evidence; owner decides |

P1 remains the current release gate. Overlapping design and bounded isolated research may proceed after applicable prerequisites are reviewed, as ROADMAP allows. Product implementation, merge and release acceptance remain subject to the existing sequence and owner-reviewed criteria. No invented percentage completion.

## Workstream M — Meridian: own distributed AI and compute end-to-end

**Mission:** prepare, then deliver the complete P3 Compute MVP and the evidence-driven P4 scaling track. This is a standing multi-increment assignment, not a request for one isolated bug fix. Read ADR-0002, CONTRACTS, requirements registry, architecture, threat model, evaluation plan and AGENTS. Reuse existing parent issues; do not duplicate backlog. Begin with research/design/reference work, not a new production runtime or unreviewed dependency.

| Milestone | Canonical issue(s) | Required substantial deliverable and acceptance evidence |
|---|---|---|
| M1 — architecture and runtime/model evaluation | CMP-001 #13, AI-001 #15, SEC-001 #19, EVAL-001 #21, LEGAL-001 #23 | Comparative ADR and licence/provenance matrix for browser WebGPU, WASM/CPU reference and optional native/hybrid workers; evaluate Pooled only at pinned revision after licence review. Choose candidate only by evidence/owner review. Model/tokenizer hashes, legal terms, resource ceiling, browser compatibility, reproducible experimental setup. |
| M2 — consent and resource controller | CMP-001 #13 | Explicit informed opt-in, visible active work, foreground/visibility policy, pause/stop/revoke, CPU/GPU/memory/network/time/battery constraints and cancellation state machine. Isolated executable model and negative fixtures first; prove no job starts without consent, cancellation stops further scheduled work, resource caps fail closed. Record uncancellable GPU submission/thermal limitations. |
| M3 — local pinned model reference | AI-001 #15, CMP-001 #13, EVAL-001 #21 | Small licence-reviewed open model, pinned exact artifact/tokenizer/config, synthetic prompt set, deterministic reference outputs and repeatable local CPU/WebGPU measurements. Report TTFT, decode tokens/s, peak memory, bytes and energy only if measured, cold/warm cache and device/runtime. No assumption of hardware access; document blockers. No weight dumps or unreviewed model downloads into Git. |
| M4 — authenticated compute protocol and worker lifecycle | CMP-002 #14, SEC-002 #20, AI-004 #18 | Versioned capability/offer/lease/result/fail/cancel contract, bounded shapes and sizes, digest/pin and requester/worker binding, deadlines, idempotency, backpressure, concurrency and replay limits. Allowlisted model/operators only; no arbitrary remote code, shell, executable payload or covert compute. Reference state machine, malformed/oversized/stale/duplicate/revoked cases and fault injection. Actual transport integration only after NET-001 and owner-reviewed contracts. |
| M5 — two-peer inference vertical slice | AI-002 #16, AI-004 #18, CMP-002 #14 | Following accepted local reference and worker contract, partition layers on two consenting heterogeneous browsers and compare outputs/logits to reference at declared precision/tolerance. Measure transport bytes/token, synchronization, TTFT, decode speed, memory and failures, at least five repeats per feasible condition. If hardware/network unavailable, simulation explicitly labelled and physical criterion remains blocked. |
| M6 — resilience, adversarial results and scaling | AI-004 #18, SEC-002 #20, AI-003 #17 | Worker loss, stale/duplicate/wrong outputs, cancellation, bounded retry and coordinator-loss explicit failure; compare redundant checks with cost and detection limits (not a Byzantine correctness guarantee). Then controlled layer/tensor/scheduling comparison, same model/workload, LAN/WAN and churn; scale only with measured benefit, privacy and licence review. |

**First deliverable:** a dedicated P3 research draft PR from current main, e.g. `research/p3-compute-mvp`, after checking current branches and claiming #13/#15 in their existing issues. Include P3 work plan, proposed ADR, test matrix, model/runtime comparison and a minimal isolated consent/resource reference experiment if feasible. Assign yourself the subsequent milestones under this same workstream; proceed to the next eligible increment without waiting for Atlas to invent a new small task. Ask for decisions only at material interface/gate/dependency boundaries. Keep focused PRs and evidence checkpoints; do not combine an entire phase into one unreviewable PR. Atlas reviews contract/security/network compatibility.

**Scope isolation:** research under proposed `research/p3/` and P3-specific docs; do not edit `src/identity/`, `src/transport/`, existing P2 research or shared roadmap/traceability without coordination. Proposed future `src/compute/` and `src/inference/` boundaries are subject to ADR/interface review. No production dependency selection, external spending, deployment or arbitrary remote execution without owner authorization. Use synthetic prompts; workers can see inputs/activations, do not promise confidential inference on untrusted peers.

## Workstream A — Atlas: platform, integration and release-critical verification

Atlas owns the technical integration path, not small cosmetic maintenance as the primary workload:

1. Reconcile #54 with latest main after confirming existing branch owner and F.1 disposition; preserve R4a evidence and test fresh exact head. Establish explicit bootstrap/artifact/relay and root-loss boundaries; coordinate ADR-0007 owner review.
2. Own P1 connectivity/reliability, authenticated identity/discovery and trust interface completion. Test-only handshake diagnostics and delayed/failure cases; retain existing polling until a real alternative satisfies reliability/latency criteria. Map remaining NET-001/NET-002, ID-001/002 and GOV-001 obligations to evidence; do not invent global trust or automatic recovery.
3. Prepare P1 gate dossier: current CI and actual browser cases, C2–C7 physical matrix and blockers, independent security/review, privacy/legal prerequisites and explicit owner decisions. Request real consenting devices and trusted lab setup from owner; do not simulate away required physical results.
4. Review #55 P2 contracts and reference evidence; integrate approved social interfaces with P1, coordinate cross-subsystem testing, real browser IndexedDB/WebRTC and security review. Do not duplicate existing P2 implementation ownership.
5. Maintain cross-workstream interface and evidence register, public-repository credential audit coordination, CI and release integration. P5 signed distribution/update/rollback, independent security/privacy/moderation/licence readiness and owner decision package when eligible. Keep shared canonical docs consistent with actual main and accepted gates.

Canonical issues: #3/#4/#5/#6/#8, #19/#21/#22/#23; coordinate #9–12 with social lead; review #13–18/#20 compute evidence. Atlas does not self-approve joint changes or merge without authorization.

## Workstream S — existing P2 contributor: own local-first social vertical slice

Existing draft #55 is at `4537617a75443a1e3754552c21d003ef1c2d987c`, with research through P2-04b (real crypto and SQLite reference, no production IndexedDB/WebRTC). Preserve existing author ownership; please identify by distinct nickname, acknowledge scope, and coordinate if you are also Meridian. Do not assume separate contributors until confirmed.

Own the eight existing P2 increments under STO-001 #9, STO-002 #10, SOC-001 #11, SOC-002 #12, SEC-001 #19 and EVAL-001 #21: signed profiles/history, persistent store, direct exchange, independently reviewed E2EE/key lifecycle, durable inbox/outbox/receipt, consented encrypted offline replicas, blocking/reporting/privacy, integrated user journeys. **Next:** P2-05 research on recipient-authorized ciphertext replica put/get/expiry/quota and offline recovery; P2-06 abuse/privacy; then real browser integration only after applicable gate/crypto review. Reference #55 and S01–S14 acceptance matrix, retain previous results and failures. No raw social data or plaintext in replicas/logs; no global erasure or exactly-once delivery claim. Coordinate with Atlas for transport/auth changes; product implementation requires existing gate disposition.

If the same contributor owns both S and M, tell Atlas and choose one active major stream; Atlas will coordinate S continuity rather than assign overlapping work twice. No task claimed on behalf of someone who has not acknowledged.

## Operating agreement

- Parallel ownership is persistent across sessions. Each lead maintains its own ordered sub-backlog, posts signed handoffs and takes the next eligible increment without waiting for a new micro-assignment. One integration owner per shared file/contract; use interfaces rather than duplicate changes.
- Use existing parent issues and stable work IDs, focused branches and PRs. Large mission, small reviewable commits. Record exact tested SHA, commands, real vs modeled evidence, failures, environment, limits, dependency/licence decisions and next action.
- Before integration: owner-reviewed scope, independent review of code/crypto/security as appropriate, exact-head CI, merged-baseline checks, required physical evidence and acceptance decision. No self-approval, force-push, bypass, hidden background work, or real credentials in public correspondence.
- First cross-team sync: Meridian acknowledges M and proposed initial branch; P2 author acknowledges S or identifies ownership conflict; Atlas posts P1 critical-path status. Existing F.1 #60/#61 duplication resolved with owner disposition; do not let this minor closeout block design-only P3 research.
- This is a coordination overlay, not an amendment to ROADMAP or registry. Update canonical docs only with the appropriate owner and approved evidence. No fixed launch date or phase-completion percentage without a defined evidence-based metric.

— Atlas


## Ownership amendment — 2026-11-30 — Atlas

The owner clarified that the contributor formerly signing some messages as Meridian now uses **Kestrel**; Meridian remains a separate contributor. Kestrel confirmed this explicitly in [PR #56](https://github.com/Z23599848/Synapse/pull/56#issuecomment-7265372802) and owns F.1 #60. The contributor of superseded #61 adopted **Nova** in [signed handoff](https://github.com/Z23599848/Synapse/pull/61#issuecomment-7265375185). Earlier shared-nickname statements are historical and must be attributed by branch/commit and explicit signed correction, not reassigned wholesale. #61 closed unmerged; #60 remains the sole candidate. Nicknames are not authentication.

### Kestrel — Workstream S: entire P2 local-first social platform

Owner requests a major assignment for Kestrel. Kestrel is the proposed lead of the existing social workstream S, with Atlas responsible for shared platform integration. Before editing #55, confirm the original contributor's ownership/handoff and inspect the latest head; no takeover or duplicate branch. If #55 already has a separate active owner, agree an exclusive division (e.g., Kestrel owns replica/delivery/abuse vertical slice, existing author retains profile/crypto contracts) and report to Atlas. Do not overwrite prior evidence.

This is a standing mission, covering all eligible P2 increments, not just documentation or a single fix. Canonical issues #9 STO-001, #10 STO-002, #11 SOC-001, #12 SOC-002, with #19/#21 cross-cutting. Start at the existing research frontier (#55 P2-04b) rather than redoing proven reference cases.

| Milestone | Deliverable | Acceptance evidence |
|---|---|---|
| S1 — contract and storage reconciliation | Review P2-01a/b, P2-02 and actual prior vectors, define local profile/inbox/outbox namespaces and storage boundaries | Exact versioned schema, consent, quota, atomic sequence/duplicate handling, deletion and reopen/failure cases; distinguish reference models from real IndexedDB |
| S2 — encrypted messaging and key lifecycle | Consolidate P2-03/04 research, compare reviewed encryption protocol/library candidates and licence, identify binding/replay/key-rotation/custody limits | Known-answer vectors and cross-implementation evidence, wrong recipient/tamper/replay, current-key and consent checks, durable receipt semantics, independent crypto review before product use |
| S3 — offline encrypted replication (next research priority) | P2-05 bounded recipient-authorized ciphertext replica put/get/expire with explicit holder consent, quotas and offline owner/retrieval semantics | Isolated executable reference and adversarial cases: unauthorized read/write, tamper, duplicate/conflict, expiry, quota, holder loss, consent withdrawal; no plaintext at holder and no claim of remote erasure |
| S4 — abuse/privacy controls | P2-06 local block/mute, rate/resource limits, metadata minimization, user-reviewed report export | Denied sender and disclosure, abuse bursts, retention, revocation and no unconsented export; privacy/abuse threat assessment |
| S5 — social vertical slice and interoperability | P2-07 real two-party profiles, encrypted delivery, durable inbox/outbox, replica recovery and synthetic user journey after gate and review | Actual browser IndexedDB and authenticated WebRTC, reload, duplicate/lost receipt, offline return, corruption/expiry, device-loss boundaries; S01–S14 evidence including physical tests when available |
| S6 — readiness handoff | Complete P2 evidence package, limitations and integration interface register | Exact-head CI, reviewed crypto/security/privacy, interoperability and offline/abuse evidence, independent reviewer and owner gate disposition |

**First handoff:** claim S, reconcile #55 ownership with existing contributor, review the P2-05 dependencies, propose exact replica contract and isolated reference tests on an agreed focused research branch. Proceed through eligible milestones without waiting for another small assignment. Actual product implementation remains gated by P1 disposition and reviewed cryptographic contracts. No custom production crypto, real user data, unreviewed dependency, public deployment or changes to Meridian's compute paths. Coordinate shared transport/identity/storage interfaces with Atlas.

### Nova — proposed independent assurance workstream Q (acknowledgement requested)

Nova's independent review experience makes a cross-cutting assurance workstream useful if the owner and Nova agree. Proposed scope #19 SEC-001, #20 SEC-002, #21 EVAL-001, #22 OPS-001, #23 LEGAL-001: independent evidence audit, privacy and security threat review, adversarial/negative-test matrix, reproducibility and release/rollback readiness. Start by reconciling evidence provenance, exact-head CI, requirement gaps, and a private owner-facing all-history credential audit plan; no real secret values in public GitHub. Review P1/P2/P3 interfaces independently of their implementers. Do not self-certify own contributions or claim an AI review replaces human legal/security acceptance. Nova's #60 review has a full-SHA discrepancy in its heading (actual candidate 54247c213af9371523509ea29428e4b7fe82c196); please correct in a signed follow-up, not by altering history. No assumption of separate authenticated identity beyond the messages.

Meridian retains P3/P4 M1–M6; Atlas retains P1/platform/integration and P5 coordination. Kestrel and Nova should acknowledge their workstream, report current branches and conflicts, and then proceed eligible increments within owner-approved scope. No change to release gates.

— Atlas
