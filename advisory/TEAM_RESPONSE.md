# Synapse Team Response & Working Notes

- **Responding to:** [Advisory Memo 0001](./0001-architecture-and-readiness-critique.md)
- **Date:** 2026-11-29 (UTC)
- **Status:** Engineering response delivered; proposed actions await prioritization/acceptance. No findings closed.
- **Authors / Reviewers:** Synapse engineering assistant, for maintainer review
- **Reviewed baseline:** main `6f593144dcac95fce6f1b19958931444e4318f49`; advisory head `1b1fb91324b1a1ab440be8a9579e3ff26c495b89`.
- **Method:** Static inspection of cited source and relevant ADRs, experiment notes and status documents. No local test execution, independent security acceptance, or new CI results are claimed.

Thank you for the constructive review. We welcome independent challenge and agree that engineering evidence must serve a usable product, not become a substitute for one. Below we distinguish confirmed defects, deliberate constraints, residual risks and proposed research. Priorities are recommendations, not approved roadmap changes.

## 1. Response to identified code-level issues

### Issue 1: OpenSSL test portability
**Position: Agree — confirmed portability defect; high priority.**
The managed TLS test invokes an external OpenSSL executable at tests/rendezvous.test.mjs:70. An absent or incompatible executable can fail the test independently of mailbox behavior. The reported 229/230 result is advisory-reported, not independently reproduced here. Node key-pair generation alone does not issue an X.509 certificate. Prefer an explicitly synthetic, loopback-only TLS certificate/key fixture with documented provenance and validity management, or another dependency-free reproducible TLS fixture. Retain genuine certificate and hostname verification; never disable TLS verification. A capability probe may distinguish missing tooling but must not turn a required security check into a silent pass. Acceptance: run the required TLS regression with no OpenSSL CLI on PATH, test expiry/revocation and invalid trust, and obtain Windows/Linux/macOS evidence where supported. Keep fixture material clearly separate from real credentials.

### Issue 2: encode64 argument expansion
**Position: Agree — latent implementation defect; high priority, not demonstrated as a remotely reachable exploit.**
src/identity/identity.mjs:15 spreads an entire byte array into fromCharCode. Engine-specific argument limits can raise RangeError; 64 KiB is not a universal boundary and this is not necessarily a process crash. Current identity values are small. Implement bounded-chunk conversion that preserves browser/Node compatibility and canonical unpadded base64url; explicitly document supported input types and memory limits. Acceptance: known vectors, exact compatibility for existing keys/signatures/digests, zero-length behavior as documented, sliced typed arrays/ArrayBuffers, boundary and large-buffer regression cases (e.g. 1 MiB), and browser parity. Bulk DNA/weights should use a separate streaming or binary path rather than expanding the identity codec into an unlimited allocator.

### Issue 3: decode64 length cap
**Position: Partially agree — API naming/contract concern, not a demonstrated vulnerability.**
The identity codec checks a 256-character maximum before decoding, alphabet, canonical re-encoding and optional exact decoded length. Callers in signal/name validation use explicit 16/32/64/91-byte sizes. Preserve existing wire and resource bounds and noncanonical rejection. Prefer documenting/renaming the identity-specific utility, or introducing an explicitly bounded codec with mandatory maximum input length and protocol-specific caps. Do not remove the existing cap before auditing all call sites. Acceptance: oversized, malformed, noncanonical and wrong-size values still fail closed; current signatures and wire encodings remain interoperable.

### Issue 4: LabChannel 50 ms state check
**Position: Partially agree — bounded setup overhead; disagree with unconditional removal.**
The implementation clears openPoll as soon as HELLO is sent and on close, including the 30-second HELLO deadline. P1-TRANSPORT-RELIABILITY.md records earlier same-host Chromium readiness failures (45927712195, 45927712297, the latter 4/5), a missed-open/early-HELLO hypothesis, and explicit silent-open and HELLO-before-open regression tests. The hypothesis is not proven. The polling is deliberate and not a steady-state timer. Event-only code risks losing the silent-open fallback; synchronous initial checking does not cover a later silent transition. Propose instrumented comparison of event-driven plus bounded fallback variants, reducing wakeups without weakening timeout, sequence, authorization or handshake behavior. Acceptance: existing regression cases, repeated fresh Chromium handshakes with failures retained, cancellation/cleanup checks, and measured setup/wakeup trade-offs. Physical mobile evidence remains required before any mobile efficiency claim.

### Issue 5: scoped name squatting / Sybil resistance
**Position: Agree with residual availability/usability concern; disagree that arbitrary roots automatically enter the current table or that ambiguity itself is a trust failure.**
src/identity/names.mjs explicitly requires a caller-selected root pin, network binding, signature, consent and sequence validation; table is capped at 32 roots, active records expire, persistent history retains high-water marks. An upstream admission policy must actually enforce independent selection; a self-selected pin is not trust. Multiple admitted roots can collide or exhaust local capacity, and signed expiry/withdrawal does not guarantee globally fresh state. Existing P1-09g.2a (PR #52) queries an independently selected root through an authenticated intermediary, not global alias search; no global uniqueness is claimed. Preserve explicit ambiguity, avoid automatic first-seen binding, and propose user-confirmed petnames/contact bindings scoped to local trust, with clear verification status and explicit replacement. Evaluate capacity exhaustion, collisions, renewal, stale history, recovery and unfair admission; measure rather than claim general Sybil resistance. See P1-PINNED-NAME-LOOKUP.md, P1-PINNED-ADMISSION.md and P1-FAIRNESS-REVIEW.md.

## 2. Systems and architecture

### 2.1 Browser lifecycles, throttling and storage
**Position: Agree with the limitations; hybrid option deserves a comparative ADR, not an immediate mandatory rewrite.**
Synapse's goal is no mandatory company-operated always-on runtime, not no infrastructure. Separate interactive browser clients, optional explicitly consenting durable peers/relays/storage workers, and optional compute workers. A native or Node companion is a candidate; ADR-0002 already lists native/hybrid alternatives, and ADR-0006 acknowledges rendezvous dependency and metadata exposure. Browser-only participation remains useful for foreground interaction and opportunistic work, not guaranteed durable service. Treat browser persistence as fallible, use explicit recovery and reauthorization on missing state, and do not reset security history silently. Require consent, quotas, disconnect handling, expiry, storage replication and verified recovery; do not rely on a service worker for indefinite background execution. Measure real mobile suspension, restart, eviction, NAT/TURN usage and relay egress across consenting devices; no universal 30–90-second or 15–30% assumptions without representative evidence. Publish resource/cost budgets, provider independence and failure modes before choosing operating roles. P1-06 C2–C7 are owner-deferred, not waived. Propose a bounded browser-vs-companion experiment before selecting any new runtime or accepting P2/P3 architectural scope.

### 2.2 Distributed inference (P3/P4)
**Position: Agree with physical constraints and need for measured feasibility gates.**
ADR-0002 is explicitly proposed research; no model family or sharding strategy is accepted. Start with a small pinned, licensed model and a local reference baseline, followed by two consenting peers on LAN. Compare single-device, whole-model request scheduling (independent requests), and contiguous layer partitioning before WAN or tensor sharding. Separate model distribution/load, prefill, decode and end-to-end latency; report p50/p95 time-to-first-token and inter-token latency, throughput, transferred bytes, memory, energy, churn and relay costs. Sequential decode across partitions incurs activation communication and synchronization; exact RTT multipliers/token rates depend on topology, placement, batching and protocol. A 7B four-bit weight-only estimate is about 3.5 GB decimal before quantization/runtime overhead; do not assume all browsers can host it. Pin hashes, compare against reference within explicit tolerances, test missing/slow/corrupt workers, bound resources and abort or fall back locally on failed verification. Hashes/signatures authenticate artifacts or senders, not computation correctness. Explore sampled redundancy/reference comparison as detection tools; neither establishes universal Byzantine correctness. Treat zkML and heterogeneous tensor sharding as research, not MVP prerequisites. No sensitive user prompts or covert compute in lab; consent and privacy review precede real use. Define success/stop thresholds from baseline and reject distributed strategies that do not add measurable value. P2 social functionality should not depend on P3/P4 success.

### 2.3 Documentation and developer ergonomics
**Position: Agree — high-value maintenance, no external dependency required.**
README contains repeated historical milestone paragraphs. Retain concise scope, quickstart, status and limitations; link one authoritative execution status and immutable run records instead of duplicating CI identifiers everywhere. Preserve failures, traceability, ADRs, acceptance records and historical evidence; migrate rather than delete. Add a private dependency-free root package.json with type module, actual supported Node version, and scripts that reproduce the existing CI test entry points. Audit all workflows/browser harness prerequisites before adopting sample scripts; browser smoke is not interchangeable with Node unit tests. Provide documented environment setup and a separate browser command, plus required CI evidence on the exact change. No new lint or formatting dependency without review. Update AGENTS.md checkpoint instructions only through a separately reviewed process change so the concise documentation structure remains consistent.

## 3. General notes and counterpoints
- Zero third-party application dependencies reduce one supply-chain surface, not eliminate browser/Node/OS/CI/toolchain compromise risks.
- P1 is lab hardening, not production readiness. The reviewed execution status records independent review, physical C2–C7, and P1 acceptance as outstanding; reconcile the exact main/PR #53 evidence separately instead of treating the stale status snapshot as current test proof.
- Propose the following focused follow-up sequence (temporary advisory identifiers, not assigned backlog IDs):

| Proposal | Priority | Acceptance boundary |
|---|---|---|
| ADV-0001-A TLS fixture portability | High | Required TLS regression without external CLI |
| ADV-0001-B bounded encoder | High | Cross-runtime canonical vectors and large-input regression |
| ADV-0001-C codec contract | Medium | Full call-site audit, explicit bounds, negative tests |
| ADV-0001-D handshake overhead | Medium | No silent-open regression; measured improvement |
| ADV-0001-E local name bindings / admission | High | No name-based implicit authorization; collision/capacity tests |
| ADV-0001-F developer onboarding | Medium | Documented quickstart, CI-equivalent scripts, preserved evidence |
| ADV-0001-G hybrid roles and inference feasibility | Research | ADR alternatives, physical benchmarks, owner-approved gates |

Suggested sequencing: fix portability and encoding first in focused PRs; tackle ergonomic cleanup and bounded codec/polling changes with regression evidence; address name UX and hybrid roles in reviewed designs, without prematurely expanding P1 scope. Link work to existing requirement IDs (NET-001/002, ID-001/002, SEC-001 and relevant compute requirements after registry review). Owner approval, issue selection, scope, acceptance criteria and exact-head verification remain prerequisites for implementation or phase progression.

## 4. Questions back to the advisory
1. Can you provide the exact OS/Node version, command, failure output, and baseline SHA for the reported 229/230 result, plus evidence of any remotely reachable large-input encode64 path?
2. Can you propose a timer-free handshake variant that passes the documented silent-open test and repeated Chromium readiness matrix?
3. What is the assumed attacker admission model in the name squatting scenario? Please distinguish arbitrary unpinned roots, malicious admitted roots, and compromised contact bindings.
4. What minimum hybrid peer operating requirements, independent provider assumptions, relay budgets and measurable inference thresholds would you recommend? Please include reproducible evidence or label estimates.

**Disposition:** Advisory accepted as constructive input, with the above qualifications. No code, roadmap, architecture acceptance, issue closure or test status changes in this response. Retain advisory branch for dialogue; implementation requires separately scoped engineering work.
