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
P0 approved for progression; P1 open. P1-09g.1 final reconciliation b2693d2d41302188386c735324e9d327eb62096e passed 69/69 identity (46288581729), 216/216 integration (46288581754), all six workflows and actual Chromium direct publication cases 46288581775 / 46288581785. Merged #51 (069d89d) under owner authorization; independent review outstanding. Earlier verified heads bca9908 and f6ef089 retained in evidence. P1-09g.2a candidate: fingerprint-targeted one-hop name lookup, explicit query/serve/disclosure consent, authenticated link and nonce binding, bounded four pending requests/5s deadline, signed current record or withdrawal from persistent snapshot, null for unavailable/denied, no automatic root admission or alias search. Six transport unit cases and actual Chromium lookup case added; CI pending. No global lookup, cold-start solution, root-loss recovery, physical C2–C7 or independent acceptance. See [execution status](docs/planning/P1-EXECUTION-STATUS.md) and [P1 readiness review](docs/reviews/P1-READINESS-001.md). P2–P5 gates unchanged.
