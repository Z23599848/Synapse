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
P0 baseline approved; P1 remains active (P1-09/P1-10). Bounded lab increments merged through PR #43 (86f998c). P1-09c.1 final head b7e8546e1a7cede7e670fdcc720da433c191304a passed 38/38 identity (46013631715), 162/162 integration including identity (46013631713), all six workflows and dedicated real IndexedDB Chromium 46013631751; merged #43 (86f998c). P1-09d candidate: root-signed scoped names and bounded volatile collision table, eight new unit cases and dedicated Chromium name exchange added. Implementation head baa426c passed all six workflows and dedicated Chromium run 46227537203; documentation head 59d1c04 passed all six workflows. PR #44 remains draft and unmerged. No global name uniqueness, durable name history, discovery propagation or name-based transport authorization. Next reconcile remaining traceability and obtain human review, then separate transport authorization and durable name history design review. No independent acceptance, global revocation, actual device migration, root-loss recovery, or transport enforcement. Physical C2–C7 deferred; P1 gate remains open. See [execution status](docs/planning/P1-EXECUTION-STATUS.md) and [Kanban](docs/planning/P1-KANBAN.md).

## Evidence checkpoint — 2026-11-29
P1-09d PR #44 exact head d2fccb25ff08c70388137d500522b5e7d6171922 passed 46/46 identity (46260173692), 170/170 integration (46260173755), all six workflows, and dedicated Chromium 46260173816. Earlier 00ee2db browser coverage omission corrected baa426c. Human review requested; draft remains unmerged. P1-09e.1 dependent candidate adds an opt-in device-authorized PeerLab wrapper requiring exact current persistent device-auth certificate, independently pinned root/device/local verifier, and explicit consent before peer allocation, signaling operations and ping, rechecking after operations and closing on denial. Seven new unit cases and real WebRTC/IndexedDB browser case added; exact candidate CI pending. No per-frame or automatic live-session revocation. No independent acceptance, global revocation, name-based trust, physical migration, root-loss recovery or production acceptance. Physical C2–C7 deferred; P1 gate open.
