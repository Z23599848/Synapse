# Work breakdown and issue mapping (proposed)

Use a GitHub Issue per bounded deliverable; stable work ID equals requirement ID for initial work packages. Split further only when interfaces and acceptance are known. Dependencies in registry; no implementation before Phase 0 review. Priority P0 for foundational and safety-critical work; P1 for MVP; P2 for scaling experiments. Assign owners only after agreement.

| Work ID | Phase | Deliverable | Prerequisites |
|---|---|---|---|
| FND-001 | P0 | Review baseline and confirm scope | none |
| FND-002 | P0 | Define CI/traceability and evidence policy | FND-001 |
| GOV-001 | P0/P1 | Cold-start dependency inventory and operator shutdown experiment | NET-001, NET-002 |
| ID-001 | P1 | Key generation, signature and replay tests | FND-001 |
| ID-002 | P1 | Recovery and collision scenario tests | ID-001 |
| NET-001 | P1 | Two-device LAN and WAN connection matrix | ID-001 |
| NET-002 | P1 | Bootstrap loss, churn and stale-record tests | NET-001 |
| STO-001 | P2 | Reload, quota and deletion tests | ID-001 |
| STO-002 | P2 | Offline recovery, corruption and expiry tests | STO-001, NET-001 |
| SOC-001 | P2 | Two-party interoperability and tamper tests | NET-001, STO-001 |
| SOC-002 | P2 | Abuse scenarios and privacy review | SOC-001 |
| CMP-001 | P3 | Consent, revocation and resource-cap tests | FND-001 |
| CMP-002 | P3 | Protocol and worker churn tests | CMP-001, NET-001 |
| AI-001 | P3 | Reference prompt set and model hash | CMP-001 |
| AI-002 | P3 | Token/logit tolerance and end-to-end performance | AI-001, CMP-002 |
| AI-003 | P4 | Controlled comparative benchmark | AI-002 |
| AI-004 | P3 | Fault injection and malicious worker tests | CMP-002, AI-002 |
| SEC-001 | P0/P1 | Threat model and security review | FND-001 |
| SEC-002 | P3 | Malformed-input and resource-exhaustion tests | SEC-001, CMP-002 |
| EVAL-001 | P0/P1 | Benchmark manifest and repeatability review | FND-001 |
| OPS-001 | P5 | Release recovery and compatibility drill | SEC-001 |
| LEGAL-001 | P0/P1 | Documented review and owner sign-off | SEC-001, CMP-001 |

## Candidate research under CMP-002 (review required)

See [typed general-purpose compute and exact-arithmetic pilot](../research/P3-TYPED-COMPUTE-LIGHT.md) for an optional diagnostic workload and workload-neutral lease design. This is a proposal linked to existing issue #14; it does not add a requirement, change P1 sequencing, or replace AI inference exit criteria. Do not implement before scope and dependency review.

GitHub Projects board proposed fields: status (Backlog/Ready/In Progress/Review/Done/Blocked), phase, work ID, priority, subsystem, dependencies, evidence link. Milestones P0–P5 correspond to ROADMAP. Suggested labels: subsystem:networking, subsystem:identity, subsystem:storage, subsystem:social, subsystem:compute, subsystem:security, subsystem:evaluation, subsystem:governance, type:research, type:spec, type:implementation, type:test, priority:P0/P1/P2. Native board/milestone/label creation depends on connector access. Repository docs remain source of truth.
