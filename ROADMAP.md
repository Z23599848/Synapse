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
P0 baseline approved; P1 remains active. #44 and #45 merged. P1-09e.2 final head 4d4e2b1d21b19298f09def23e2664a09c4c5dacf passed 60/60 identity (46271842472), 184/184 integration (46271842495), six workflows and two visible Chromium idle withdrawal cases (46271842402 / 46271842382; local 203/203 ms, remote 205/204 ms, one physical host); merged #46 (e9d60ef) under owner authorization. P1-09e.3a candidate: opt-in serial inbound application-frame authorization gate (PING/PONG/DISCOVERY), exact current persistent device certificate on dispatch, 8 frames/32768 bytes including active frame, one inbound check at a time, 100–2000 ms check deadline, close on failure or overflow. Eight new transport unit cases and real Chromium incoming ping withdrawal case; exact-head CI pending. No outbound per-frame gate, HELLO authorization gate, automatic global propagation, instantaneous revocation or atomicity with downstream asynchronous work. Other checks may overlap the ingress gate, browser suspension delays checks, storage calls cannot be cancelled. No independent acceptance, production performance claim or physical C2–C7; P1 remains open. Next verify candidate; assess outbound boundary, durable name history and measured resource overhead. See [execution status](docs/planning/P1-EXECUTION-STATUS.md) and [Kanban](docs/planning/P1-KANBAN.md).
