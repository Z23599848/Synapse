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
P0 approved; P1 active. P1-09e.3a final head be46a03b9eb25aa2b629f76f57ed995fd539356a passed 60/60 identity (46276443660), 192/192 integration (46276443650), all six workflows and actual Chromium incoming authorization cases 46276443635 / 46276443676; merged #47 (7832879) under owner authorization. Authorized ping RTT 2.1/1.8 ms, single physical host, no comparative benchmark. P1-09e.3b candidate: opt-in bounded serial outbound PING/PONG/DISCOVERY authorization before actual channel send, 8 frames/32768 bytes, 100–2000 ms check deadline, close on denial/timeout/overflow, recheck backpressure at send. Synchronous discovery call means enqueue, not transmission confirmation in opt-in mode. Nine new transport cases and real Chromium direct protocol ping withdrawal case; exact-head CI pending. No HELLO gate, globally instantaneous revocation, atomicity with downstream side effects, cancellation of already submitted storage work, or guaranteed latency. Separate inbound/outbound/monitor/API checks may overlap. No independent acceptance, comparative overhead benchmark or physical C2–C7; P1 remains open. Next verify outbound candidate, benchmark authorization overhead, and design durable name history. See [execution status](docs/planning/P1-EXECUTION-STATUS.md) and [Kanban](docs/planning/P1-KANBAN.md).
