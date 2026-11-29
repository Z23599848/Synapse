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
P0 approved; P1 active. P1-09f final head 764530ce555c8301b5d812167e2e0f5197b97759 passed 68/68 identity (46282097600), 209/209 integration (46282097624), six workflows and actual Chromium multi-tab persistence cases 46282097607 / 46282097625; merged #50 (0b4f24f) under owner authorization. P1-09g.1 candidate: direct root-signed name publication over authenticated DiscoveryNode links, independent scope and peer pins, explicit send/receive and disclosure policy, live consent at persistent commit, existing discovery replay/resource budgets. Six transport and one identity regression plus real Chromium two-root publication case; exact-head CI pending. Root-as-transport-peer only; no delegated device name publication, third-party forwarding, automatic lookup, global uniqueness, cold-start solution, malicious storage rollback protection or independent acceptance. Publication enqueues, no delivery acknowledgment; already committed data cannot be recalled. Physical C2–C7 deferred; P1 open. Next verify candidate and consolidate P1 residual risks/requirements. See [execution status](docs/planning/P1-EXECUTION-STATUS.md) and [Kanban](docs/planning/P1-KANBAN.md).
