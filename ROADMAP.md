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
P0 engineering baseline approved for progression; historical P0 review and formal traceability acceptance still require reconciliation. P1 remains active. Main contains #25–#50 (0b4f24f). P1-09g.1 exact head f6ef089b0a022aeff3f57109443d5c758ef1ecbd passed 69/69 identity (46286849779), 216/216 integration (46286849799), all six workflows and actual Chromium direct publication cases 46286849828 / 46286849790. Original implementation bca9908 also passed six workflows; successor changed execution status only. PR #51 remains draft, unmerged, pending human review and reconciliation-head CI. Root-as-transport-peer only; delegated name publication, third-party lookup/forwarding, full cold start, physical C2–C7, root-loss recovery, independent security and legal review remain outstanding. No global uniqueness or revocation, production scalability, or pilot acceptance. See [P1 readiness review](docs/reviews/P1-READINESS-001.md), [execution status](docs/planning/P1-EXECUTION-STATUS.md) and [Kanban](docs/planning/P1-KANBAN.md). P2–P5 gates unchanged.

P1-09g.2a dependent candidate: fingerprint-targeted one-hop name lookup, explicit query/serve/disclosure consent, authenticated link and nonce binding, bounded four pending requests/5s deadline, signed current record or withdrawal from persistent snapshot, null for unavailable/denied, no automatic root admission or alias search. Six transport unit cases and actual Chromium lookup case added; CI pending. No recursive forwarding, global alias lookup, globally current resolution, delivery guarantees, root-loss recovery, physical C2–C7 or independent/production acceptance. Known root pin is required; unavailable does not prove absence.
