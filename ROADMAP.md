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
P0 approved; P1 active. P1-09e.3b final head dcdbf07e22ec044ef2ab2c4ee7249a489c8bf8c3 passed 60/60 identity (46278071634), 201/201 integration (46278071614), all six workflows and two actual Chromium outbound withdrawal cases (46278071635 / 46278071681; authorized RTT 2.0/1.6 ms); merged #48 (f42f17f) under owner authorization. P1-09e.4 candidate: controlled one-sided gate overhead experiment comparing boundary-only, inbound, outbound and both gates in real Chromium/WebRTC/IndexedDB; two reversed-order repeats, 5 warm-ups and 20 measured pings per direction/config/repeat, 320 measured pings per harness, raw RTT and ledger check elapsed samples, exact expected check counts. CI and benchmark results pending. Single physical host, sequential synthetic ping workload, no WAN, CPU/energy, memory, concurrent-session or throughput saturation benchmark. No production defaults, independent acceptance, global/instant revocation or physical C2–C7; P1 open. Next inspect raw benchmark results and verify all six workflows; durable name history remains next independent implementation. See [execution status](docs/planning/P1-EXECUTION-STATUS.md) and [Kanban](docs/planning/P1-KANBAN.md).
