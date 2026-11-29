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
P0 approved; P1 active. P1-09e.4 exact head 3b08af55fbac3714bfa9d6680846b8560977c43d passed 60/60 identity (46278500063), 201/201 integration (46278500074), six workflows and two actual Chromium benchmarks (46278500078 / 46278500299; 640 measured RTTs, 640 measured ledger checks). Median RTT baseline 0.5/0.4, inbound 1.4/1.4, outbound 1.4/1.3, both 2.2/2.1 ms; both p95 2.7/2.5 ms, max 2.8/7.7 ms. Merged #49 (9d09775) under owner authorization. P1-09f candidate: explicitly provisioned persistent network/verifier scoped name table in strict IndexedDB, signed-wire history, reverify all stored signatures (including expired historical records), atomic optimistic compare/commit with three attempts, 32 retained roots, durable clock high-water, collision/rename/withdrawal persistence. Eight new unit cases and real Chromium same-origin tab/reopen case; exact-head CI pending. No global name uniqueness, distributed discovery, transport trust, rollback resistance to malicious storage replacement, physical migration or independent acceptance. Snapshot resolution is not a global or continuously current view. Physical C2–C7 deferred; P1 open. Next verify exact candidate and dedicated browser persistence case. See [execution status](docs/planning/P1-EXECUTION-STATUS.md) and [Kanban](docs/planning/P1-KANBAN.md).
