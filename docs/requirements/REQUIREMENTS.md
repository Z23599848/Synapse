# Requirements baseline v0.1 — proposed

The machine-readable [registry](registry.json) is canonical; IDs are stable. All requirements are proposed until owner approval; targets are not validated. Changes require a reviewed ADR or issue and updated traceability. Each row describes expected behavior and a verification method; numerical limits must be chosen with evidence.

| ID | Area | Requirement | Verification |
|---|---|---|---|
| GOV-001 | Governance | No company-operated always-on runtime dependency in the target architecture; enumerate all bootstrap, relay, artifact and DNS dependencies and distinguish prototype exceptions. | Cold-start dependency inventory and operator shutdown experiment |
| ID-001 | Identity | Generate an identity locally; sign and verify profile updates; reject tampered or stale updates. | Key generation, signature and replay tests |
| ID-002 | Identity | Specify key recovery, device migration, revocation and username collision handling without assuming a global authority. | Recovery and collision scenario tests |
| NET-001 | Networking | Establish authenticated browser peer sessions with explicit bootstrap and signaling, and document NAT traversal and relay fallback. | Two-device LAN and WAN connection matrix |
| NET-002 | Networking | Discover peers and signed name records without a mandatory company service after initial onboarding; test cold start separately. | Bootstrap loss, churn and stale-record tests |
| STO-001 | Storage | Persist local profile and messages with quotas, versioning and user-controlled removal. | Reload, quota and deletion tests |
| STO-002 | Storage | Replicate authorized encrypted objects across consenting peers with bounded retention and recoverability when owner is offline. | Offline recovery, corruption and expiry tests |
| SOC-001 | Social | Exchange signed profiles and deliver end-to-end encrypted messages, including duplicate handling and offline behavior. | Two-party interoperability and tamper tests |
| SOC-002 | Social | Support blocking, reporting, abuse controls and privacy-preserving discovery before public launch. | Abuse scenarios and privacy review |
| CMP-001 | Compute | Require explicit informed opt-in, resource budgets, pause/revoke, and foreground-aware compute; no hidden work. | Consent, revocation and resource-cap tests |
| CMP-002 | Compute | Advertise measured capabilities; negotiate versioned jobs with bounded inputs, leases, deadlines, cancellation and result IDs. | Protocol and worker churn tests |
| AI-001 | Inference | Run a pinned small open model locally and establish reproducible reference outputs and performance. | Reference prompt set and model hash |
| AI-002 | Inference | Execute one generation across two heterogeneous browsers using layer sharding; compare to reference. | Token/logit tolerance and end-to-end performance |
| AI-003 | Inference | Evaluate tensor sharding and adaptive scheduling against layer sharding; scale only when measured gains justify overhead. | Controlled comparative benchmark |
| AI-004 | Inference | Recover or fail explicitly on worker loss; reject stale, duplicate or invalid outputs and isolate untrusted workloads. | Fault injection and malicious worker tests |
| SEC-001 | Security | Define data exposure, threat boundaries, key handling, dependencies, update trust and residual inference privacy risks. | Threat model and security review |
| SEC-002 | Security | Prevent arbitrary remote code execution through jobs; restrict kernels/models, cap allocation, rate-limit and validate frames. | Malformed-input and resource-exhaustion tests |
| EVAL-001 | Evaluation | Record reproducible latency, throughput, correctness, energy, bandwidth, memory, availability and cost results with environment and baselines. | Benchmark manifest and repeatability review |
| OPS-001 | Operations | Define signed releases, protocol compatibility, rollback, incident handling and decentralized availability of application/model artifacts. | Release recovery and compatibility drill |
| LEGAL-001 | Governance | Assess consent, privacy, safety/moderation, model and dependency licences, and distribution rules before external deployment. | Documented review and owner sign-off |

Functional vs non-functional allocation is cross-cutting; consent, security, privacy, performance and resilience are release gates. A requirement is not verified until a linked result is reviewed.
