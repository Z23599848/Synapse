# Engineering roadmap (proposed)

| Gate | Outcome | Exit evidence |
|---|---|---|
| P0 Foundation | Vision, requirements, architecture, risk, ADR, traceability, work queue | Owner approves baseline and experiments; CI documentation gate reviewed |
| P1 Connectivity | Two consenting heterogeneous devices, identity and authenticated peer transport | LAN/WAN connection matrix, churn tests, documented bootstrap exception |
| P2 Local-first social | Signed profiles, encrypted messaging, offline replication | Interoperability, offline and abuse tests |
| P3 Compute MVP | Opt-in worker, pinned model, two-peer layer-sharded inference | Reference correctness, resource caps, fault handling and benchmark |
| P4 Scaling research | Dynamic scheduling, tensor sharding, peer diversity | Comparative LAN/WAN results, dropout and cost/energy curves |
| P5 Pilot readiness | Distribution, security, privacy, governance, moderation | Owner sign-off, independent review, no unresolved critical risk |

Gates are sequential for release decisions; research can overlap after dependencies are satisfied. No fixed dates or throughput claims. See [backlog](docs/planning/BACKLOG.md).

## Current checkpoint (2026-11-29)
P0 approved for progression; P1 open. P1-09h.1 final head fbb60382f27c46c14c07a08bc43b2baf7823a106 passed 77/77 identity (46289545640), 230/230 integration (46289545645), six workflows and actual Chromium replacement cases 46289545603 / 46289545614; merged #53 (6f59314) under owner authorization. P1-08/R4a candidate: fresh isolated Chromium context with cache disabled and both known loopback application origins stopped; require both navigation failures and absent app controls, while previously authenticated loaded peers still ping and retrieve verified DNA. Root-loss policy documented as a proposed no-silent-recovery boundary; no runtime/key policy change. CI and actual R4a output pending. No autonomous cold start, independent physical provider or WAN evidence; a trusted available client artifact, independently verified pins and reachable rendezvous remain necessary. Root-loss continuity, physical C2–C7, independent review and legal review remain outstanding; P1 gate open. See [execution status](docs/planning/P1-EXECUTION-STATUS.md) and [P1 readiness review](docs/reviews/P1-READINESS-001.md). P2–P5 release gates unchanged; P2 design preparation may proceed within existing dependency policy.
