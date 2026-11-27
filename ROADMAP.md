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
P0 baseline approved; P1 remains active (P1-09/P1-10). Bounded lab increments merged through PR #42 (70f5d8b). P1-09b final exact head 379912146afb8ed2beedbb6e7bafa70981e60bfb: 30/30 identity (46005335202), 154/154 integration including identity (46005335162), all six workflows and dedicated four-context Chromium 46005335201 passed; merged #42 (70f5d8b). Prior harness failure 46004815679 retained. P1-09c.1 PR #43 pre-browser-extension head 0353ebe61b7d33c2ed68878820a501f908416be7 passed 38/38 identity (46005561276), 162/162 integration including identity (46005561263), all six workflows; existing Chromium 46005561271 exercised delegation only. This candidate reconciles the #42 baseline and adds a real IndexedDB withdrawal case to tests/browser/device-delegation-smoke.mjs; exact new-head CI and dedicated case output pending. No merge until both pass. Next verify withdrawal browser case, then bounded review/merge; signed names and transport authorization integration remain separate. No independent acceptance, global revocation, actual device migration, root-loss recovery, or transport enforcement. Physical C2–C7 deferred; P1 gate remains open. See [execution status](docs/planning/P1-EXECUTION-STATUS.md) and [Kanban](docs/planning/P1-KANBAN.md).
