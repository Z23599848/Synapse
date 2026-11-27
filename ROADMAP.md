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

## Current checkpoint (2026-11-27)
P0 baseline approved; P1 remains active (P1-09/P1-10). SR-01–06a and SR-07a–d bounded lab increments merged through PR #40 (85fd26e). Current P1-09a local identity persistence: 22/22 identity, 146/146 integration and six initial workflows passed; dedicated Chromium pending. P1-09b independent root/device delegation design proposed; next final CI/merge and bounded delegation implementation. Physical C2–C7 deferred, not waived; P1 exit and P2–P5 gates unchanged. See [execution status](docs/planning/P1-EXECUTION-STATUS.md) and [Kanban](docs/planning/P1-KANBAN.md).
