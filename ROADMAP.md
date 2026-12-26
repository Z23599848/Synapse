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
P0 approved for progression; P1 open. P1-09g.2a final head 154df064fc13f637dd2deefdc7e280631d050ec3 passed 69/69 identity (46289039434), 222/222 integration (46289039252), all six workflows and actual Chromium lookup cases 46289039278 / 46289039270; merged #52 (3c6fc2f) under owner authorization. P1-09h.1 candidate: root-assisted local atomic device replacement for one scope; verify independently pinned old/new device, root/verifier and both signed records, advance known old authorization to withdrawal and add previously unseen replacement authorization in one strict IndexedDB transaction. Exact retry idempotent; conflict, capacity or invalid pair fails closed. Fresh replacement possession proof remains separate. Eight new identity tests and actual Chromium replacement/reopen case; exact-head CI pending. No private-key export, root-loss recovery, globally atomic rotation, automatic propagation, cross-scope withdrawal, production recovery UX or physical device-loss/migration evidence. Existing valid old authorizations at uninformed verifiers remain a risk. Independent review, C2–C7 and P1 gate outstanding. See [execution status](docs/planning/P1-EXECUTION-STATUS.md) and [P1 readiness review](docs/reviews/P1-READINESS-001.md). P2–P5 gates unchanged.

## Integration candidate — 2026-12-24

P1/P2 lab integration evidence: [consolidated candidate](docs/reviews/P1-P2-INTEGRATION-20261224.md). P1 remains open; P2–P5 release gates unchanged.
