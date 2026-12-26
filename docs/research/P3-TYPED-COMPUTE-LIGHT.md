# Proposed P3 research design: typed general-purpose compute and LIGHT pilot

Status: PROPOSED / review required. 2026-12-01. Work ID: CMP-002 (issue #14); related CMP-001 (#13), SEC-002 (#20), EVAL-001, AI-001/002/004. This is a design proposal, not an accepted ADR, a new requirement, an implementation, or a change to the P1 gate. Existing AI inference deliverables remain intact. Implementation requires applicable gate/dependency review and owner approval.

## Decision requested

Make the compute control plane workload-neutral, but permit only versioned, independently reviewed, locally installed kernels. Keep AI inference as the roadmap MVP. Consider a small exact-arithmetic workload as a diagnostic pilot for scheduling, correctness and worker churn, not as a replacement for model sharding. LIGHT (mathematical research) is an illustrative prospective client; no dependency on its source, deployment, candidate assignments or proprietary state. Use public synthetic fixtures only. Do not accept source code, shell commands, arbitrary WASM modules or arbitrary URLs from peers.

Alternatives: (A) inference-specific protocol (less initial work; later generalization may require breaking changes); (B) fully arbitrary remote execution (rejected: isolation and abuse risk); (C) typed allowlisted kernels behind a common control plane (proposed: modest abstraction cost; requires registry and validation). No new mandatory centralized service. Requester is a per-request coordinator; external providers are optional independently approved adapters, not bootstrap requirements.

## Control plane and data plane

Reuse authenticated identity and peer transport concepts, not the existing discovery envelope for bulk compute. On main, session.mjs currently permits HELLO/PING/PONG/DISCOVERY, frame 4096 bytes and queue 65536 bytes. Discovery has bounded lifetime/rate budgets; do not bypass or increase these to carry jobs. Propose a separate negotiated compute channel/protocol with independent limits and explicit resource consent. Bulk blobs need a later separately reviewed chunk protocol with bounded reassembly, content hashes, backpressure, expiry and retention. No bulk transfer in the first pilot.

Candidate contract, for review only:
- CAPABILITIES: protocol/kernel version, digest, exact integer limits, measured workload rate, available CPU/memory and maximum lease duration. Capacity is a hint, not authority; do not disclose unnecessary hardware identifiers.
- COMPUTE_OFFER/ACCEPT: pinned kernel, requested bounds, maximum resource budget, consent scope, provider policy. Worker must reject unknown version, unsupported operation and expired scope before allocating.
- JOB_LEASE: request ID, job ID, attempt/lease ID, coordinator and worker identities, kernel ID/version/content hash, canonical input digest, bounded typed input, expiry, budget, cancellation token or binding.
- JOB_RESULT/FAIL/CANCEL/HEARTBEAT: bind exact lease, job and input/kernel digest, outcome, canonical bounded result and usage metrics. No unrestricted error details. Maintain bounded replay/deduplication state. A signature authenticates attribution, not mathematical correctness.

Proposed semantics: at-least-once delivery under retry; stable job identity, distinct attempt IDs, one active lease per worker/job in pilot, coordinator commits at most one validated result, late or expired results cannot complete a reassigned job. Reject overlaps/gaps in the planned partition. Use monotonic local deadlines plus explicit clock assumptions for signed expiry. Cancellation/consent withdrawal stops future work and terminates bounded chunks; no guarantee of instant global cancellation. Coordinator loss initially terminates or explicitly fails; future checkpoint recovery is a separate experiment.

## Pilot kernel: exact bounded Mersenne trial factoring

Use a non-production deterministic kernel `mersenne.trial-factor.v1`. Given an odd prime exponent p and inclusive integer interval [k_lo,k_hi], examine q=2kp+1 where q mod 8 is 1 or 7. Return verified proper divisors if found. All integer fields encoded as canonical decimal strings, no JS Number for wide arithmetic. Initial lab caps (proposed, tighten after measurement): 3 <= p <= 127, k_hi <= 100000, interval length <= 1000, request/result <= 2048 UTF-8 bytes, <= 1 lease per worker, <= 2 s wall clock per lease. Explicit preflight and resource checks; bounded batches allow stop. This is a test workload, not a general production factoring engine. The congruence filters apply to prime factors for odd prime p; candidate q need not itself be prime if it is a verified proper divisor.

A reported divisor is accepted only if the coordinator checks 1 < q < 2^p-1, q=2kp+1 with k inside the assigned interval, and modular exponentiation powmod(2,p,q)=1 using exact arithmetic. A positive witness proves compositeness. A "no factor in range" result is not proof of exhaustive work or primality: independently replay small negative shards in lab, and mark unverified coverage as such; duplication alone does not guarantee correctness under collusion. No production PRP/LL claim.

Public fixtures: p=11, q=23 at k=1 (also 89 at k=4); p=23, q=47 at k=1; p=31, small intervals with no factor; include boundary endpoints and malformed numbers, expired lease, wrong input hash, forged witness, out-of-range k, missing coverage, duplicated result, canceled job, worker loss. Compare the union of validated results to a single exact reference over identical intervals. A proposed second pilot can use modular exponentiation for public synthetic inputs, not arbitrary code.

## Scheduler and resource model

Partition independent ranges into bounded nonoverlapping shards; assign by measured verified throughput and consented available capacity. Use a simple deterministic queue first; adaptive chunking and speculative duplication only after measuring overhead and documenting policy. Backpressure: cap active leases, bytes, CPU time, memory, and retries; stop when budget or consent expires. Maintain a visible worker UI with current workload, opt-in scope, pause/revoke and resource limits; do not auto-start background workloads, bypass browser throttling, or use unapproved third-party resources. No earnings, free capacity or speedup guarantee.

Optional native workers (reviewed separately) could use GMP, CUDA or audited fixed kernels for large inputs. Browser workers could use BigInt or reviewed WASM/WebGPU; portable exact GPU arithmetic is not assumed. External math or cloud GPU adapters must be configured by the owner, comply with provider terms and quotas, use explicit data disclosure, egress allowlists, credentials held locally (never sent to peers or logs), cost ceiling and cancellation. No arbitrary provider URL execution, free-tier quota evasion, or dependency on a provider. Quantum adapters are out of first pilot scope.

## Why not split successive Lucas–Lehmer iterations?

For M=2^p-1, s_(i+1)=(s_i^2-2) mod M. Each iteration depends on the previous one. Different exponents and factor ranges are independent; consecutive LL iterations are not. A full 180-million-bit residue is approximately 22.5 MB. Moving one residue each way for every iteration would cost approximately 8.1 PB over the complete chain, before overhead. Prefer resident state on one authorized accelerator, checkpoint in infrequent batches, and independently verify final results. Distributed NTT within one iteration is a later tightly coupled HPC experiment; benchmark communication before claiming speedup. Never treat a PRP result or absence of factors as proven primality. Use official PrimeNet assignment/status if production Mersenne research is eventually pursued.

## Proposed acceptance and evidence (no tests run)

| Test ID | Criterion |
|---|---|
| CMP-002-R1 | One coordinator, two consenting local/synthetic workers; deterministic partitions exactly cover a small fixture; all positive witnesses independently verified and negative lab shards replayed. |
| CMP-002-R2 | Unknown kernel/version, malformed fields, oversized payload, invalid pin/hash, stale and duplicate lease/result rejected; no work before explicit consent. |
| CMP-002-R3 | Disconnect one worker mid-job, reassign with bounded retry, reject late old result, no double commit; revoke worker consent during a bounded batch. |
| CMP-002-R4 | Compare single reference, 1/2/4 peers, minimum five repeats; report verified jobs/s, setup + wall time, bytes/job, p50/p95 latency, failure rate, CPU/memory and energy where instrumented, with hardware and limitations. |
| CMP-002-R5 | Threat review: forged results, collusion, replay, exhaustion, malicious capability reports, coordinator failure, privacy and external-provider spending. |

Suggested progression: design review under #14 -> isolated local reference and protocol tests after gate review -> two authenticated peers on same host -> two physical devices on LAN/WAN -> optional external provider adapter review. P1 connectivity, consent and security dependencies are still binding. Record exact commits, commands, environment, raw artifacts, actual results and reviewer in the existing evidence/traceability process. No independent acceptance, CI outcome or implementation claimed here.

## Open decisions

- Is a workload-neutral lease envelope acceptable while keeping model inference as P3 exit evidence?
- What are approved kernel manifest signing, version compatibility, resource quotas and cancellation semantics?
- Should the first exact arithmetic pilot be a diagnostic experiment before two-peer inference, or remain deferred until P3?
- Does compute require a dedicated authenticated WebRTC channel, and what bulk-data design should be investigated later?
- Repository metadata currently indicates public visibility while README/SECURITY describe private pre-release research. Owner should reconcile separately before any sensitive material or public deployment; this proposal contains only synthetic examples and no credentials. No visibility change requested here.
