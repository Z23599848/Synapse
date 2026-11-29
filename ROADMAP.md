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
P0 baseline approved; P1 remains active. #44 merged d07bcc1. P1-09e.1 final reconciliation head ff18c587cb39c1b4c5515aabcdb5717524970903 passed 53/53 identity (46265883384), 177/177 integration (46265883376), six workflows and actual Chromium transport cases 46265883432 and 46265883369; merged #45 (db60682) under owner authorization. P1-09e.2 candidate: opt-in periodic device authorization monitor, initial deadline, fixed timer bounds, one periodic check in flight, close on denial/timeout, timer cleanup and no late reopening. Seven new unit cases and idle real-WebRTC/IndexedDB withdrawal case added. Exact-head CI pending. No per-frame enforcement, instantaneous or global revocation, durable name history, production acceptance or independent review. Browser throttling, suspension, uncancellable storage work and explicit API check concurrency remain limitations; physical C2–C7 deferred, P1 gate open. Next verify candidate, then assess per-frame enforcement and durable name history. See [execution status](docs/planning/P1-EXECUTION-STATUS.md) and [Kanban](docs/planning/P1-KANBAN.md).
