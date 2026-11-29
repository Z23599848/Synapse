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
P0 baseline approved; P1 remains active. P1-09d exact head d2fccb25ff08c70388137d500522b5e7d6171922 passed 46/46 identity (46260173692), 170/170 integration (46260173755), six workflows and dedicated Chromium 46260173816; merged #44 (d07bcc1) after explicit owner authorization. Prior browser coverage omission at 00ee2db corrected baa426c. P1-09e.1 PR #45 head 3b2e0dee3cbe01e0f4bf746bf4cb9767431ab040 passed 53/53 identity (46265568039), 177/177 integration (46265567974), all six workflows, real Chromium WebRTC/IndexedDB device authorization case in 46265567976 and 46265567969. Reconciled against merged #44 without rewriting history; exact reconciliation-head CI pending. Do not merge before final checks. Next: verify reconciliation head, integrate #45, then evaluate bounded live-session authorization guard. No per-frame enforcement, idle-session monitoring, distributed/global revocation, durable name history, name-based trust, independent acceptance or production approval. Physical C2–C7 deferred; P1 gate open. See [execution status](docs/planning/P1-EXECUTION-STATUS.md) and [Kanban](docs/planning/P1-KANBAN.md).
