# P1-READINESS-001 — engineering readiness self-assessment
Date: 2026-11-29. Baseline main 0b4f24fcd2ff03b068e947c66e0df78b441a15ae (#50); candidate f6ef089b0a022aeff3f57109443d5c758ef1ecbd (#51). Work IDs ID-002 / NET-002 / SEC-001 / EVAL-001. Author self-assessment, not independent V&V, owner acceptance or gate approval.

## Whole-project measurement
ROADMAP defines six sequential release gates. Current roadmap records P0 baseline approval for engineering progression; original P0-REVIEW-001 still describes owner/final review outstanding, and registry/traceability have not recorded full requirement acceptance. Preserve historical review; confirm formal sign-off separately. P1 active; P2 local-first social, P3 compute MVP, P4 scaling, P5 pilot not started as development phases. Early cross-cutting evidence does not mean those phases are accepted. Twenty product requirements and twenty-two work items including foundation items; all 22 verification_status values not_verified. Nine product requirements have linked partial evidence (GOV-001, ID-001, ID-002, NET-001, NET-002, SOC-002, SEC-001, EVAL-001, OPS-001); no full product requirement verified in registry. Count of evidence links or test cases is not percentage complete.
For conversation/planning only: rough overall development estimate 25–30%, P1 implementation 75–85%, P0 foundation deliverables 100% for progression. These are subjective, not an effort-weighted earned-value estimate, contractual milestone, or release forecast. Equal gate count is one of six (P0 for progression), not a measure of engineering effort. Later AI and scaling work may be disproportionately difficult. No approved work weights or cost/schedule baseline.
## Requirement-level disposition
| Requirement | Bounded evidence | Outstanding acceptance / next action |
|---|---|---|
| GOV-001 #3 | Origin-off loaded peers, signed delivery, DNA, route failover | Full cold start, independent provider/artifact hosting, durable dependency shutdown |
| ID-001 #4 | Local nonextractable keys, signed signaling, replay, persistence | Profile signing interoperability (P2 interface), independent crypto review |
| ID-002 #5 | Device delegation, revocation, name history and collision tests; direct publication candidate | Physical migration, root-loss recovery decision, delegated root/device binding and independent review |
| NET-001 #6 | Authenticated WebRTC, fallback, frame/resource controls, benchmark | Owner-deferred physical C2–C7 including heterogeneous LAN/WAN/NAT/lifecycle/relay; libp2p comparison |
| NET-002 #8 | One-hop peer/route hints and direct signed name publication candidate | Consent-bounded third-party name query/forwarding, bootstrap loss/churn, cold start, physical validation |
| SEC-001 #19 | Threat model and author hardening, replay, policy, resource limits | Independent review, key loss, trust configuration, update/rollback, inference privacy, product controls |
| EVAL-001 #21 | Reproducible one-host RTT and authorization benchmark | Physical heterogeneous tests, throughput/concurrency/memory/energy/bandwidth/cost, acceptance targets |
| LEGAL-001 #23 | Preliminary obligations identified in governance/risk docs | Specialist analysis, working compute consent evidence and owner sign-off |
| STO-001/002 #9/#10 | DNA/identity prototype components reusable; no full social storage evidence | Versioned local profiles/messages, encrypted replication, quota/deletion/offline recovery (P2) |
| SOC-001/002 #11/#12 | Early discovery metadata/admission limits partially support abuse control | Signed profiles, E2EE messages, offline delivery, blocking/reporting/privacy/safety acceptance (P2) |
| CMP-001/002 #13/#14 | Proposed requirements only | Explicit worker consent, resource caps, leases and cancellation (P3) |
| AI-001/002/003/004 #15–18 | Proposed requirements only | Pinned model, reference correctness, heterogeneous layer sharding, comparative scheduling, fault handling (P3/P4) |
| SEC-002 #20 | Transport malformed-frame controls only, not job acceptance | Restrict workloads/kernels and job allocations, adversarial tests (P3) |
| OPS-001 #22 | Partial signed alternate-origin delivery evidence | Signed production release, rollback/compatibility, incident response (P5) |

## Risk and decision register for next P1 work
- R01 cold-start/NAT: high, open. No zero-infrastructure claim. Physical C2–C7 remain owner-deferred rather than passed. Keep runbook, test independent bootstrap availability.
- R02 lifecycle and quotas: high, open. Timer throttling, suspension, IndexedDB deletion and rollback remain limitations. Physical device recovery not demonstrated.
- R05 malicious peers/privacy: critical cross-cutting, open. Local admission/queue controls reduce bounded risks but do not establish Sybil resistance, anonymity, global revocation or safe distributed inference. No production acceptance.
- R09 updates/availability: high, open. Verified artifact delivery is not a complete signed release/rotation/rollback process.
- R10 drift: medium, active mitigation. One current handoff, preserve failed runs, independent review outstanding, branch protection disabled. Do not change settings without separate authority.
- R03/R04/R06/R07/R08 remain open for compute, moderation, legal and economics phases; no inference or social product acceptance.
## Exit checklist and prioritized sequence
1. Reconcile #51 current evidence, check exact new-head six workflows, obtain explicitly requested human review. Keep draft unmerged until eligible; earlier owner authority for bounded integration is not independent review.
2. Propose P1-09g.2 one-hop bounded name query with independently selected root pins, recipient disclosure policy, freshness, replay/resource limits, durable withdrawal behavior and explicit no global uniqueness; test real WebRTC. No automatic trust or mandatory central service.
3. P1-09h root-loss/migration decision and threat analysis; do not export nonextractable root private keys or imply identity continuity after root loss without a reviewed recovery mechanism.
4. Review full cold-start and provider dependencies; execute only reproducible lab cases, mark external/physical blockers explicitly.
5. Independent P1 review, owner-deferred C2–C7 disposition and preliminary legal review; approve P1 gate separately before P2 implementation. No parent issue closure based on these partial results.

## Pinned name lookup checkpoint — 2026-11-29
P1-09g.2a final head 154df064fc13f637dd2deefdc7e280631d050ec3 passed 69/69 identity (46289039434), 222/222 integration (46289039252), all six workflows and actual Chromium lookup cases 46289039278 / 46289039270; merged #52 (3c6fc2f) under owner authorization. No recursive forwarding, global alias lookup, globally current resolution, delivery guarantees, root-loss recovery, physical C2–C7 or independent/production acceptance. Known root pin is required; unavailable does not prove absence.

## Subsequent disposition
P1-09g.1 final reconciliation b2693d2d41302188386c735324e9d327eb62096e passed 69/69 identity (46288581729), 216/216 integration (46288581754), all six workflows and actual Chromium direct publication cases 46288581775 / 46288581785. Merged #51 (069d89d) under owner authorization; independent review outstanding. Earlier verified heads bca9908 and f6ef089 retained in evidence. P1-09g.2a final head 154df064fc13f637dd2deefdc7e280631d050ec3 passed 69/69 identity (46289039434), 222/222 integration (46289039252), all six workflows and actual Chromium lookup cases 46289039278 / 46289039270; merged #52 (3c6fc2f) under owner authorization. All parent verification statuses unchanged; independent review remains outstanding. The original assessment above is historical.

## Local device replacement checkpoint — 2026-11-29
P1-09g.2a final head 154df064fc13f637dd2deefdc7e280631d050ec3 passed 69/69 identity (46289039434), 222/222 integration (46289039252), all six workflows and actual Chromium lookup cases 46289039278 / 46289039270; merged #52 (3c6fc2f) under owner authorization. P1-09h.1 final head fbb60382f27c46c14c07a08bc43b2baf7823a106 passed 77/77 identity (46289545640), 230/230 integration (46289545645), six workflows and actual Chromium replacement cases 46289545603 / 46289545614; merged #53 (6f59314) under owner authorization. No private-key export, root-loss recovery, globally atomic rotation, automatic propagation, cross-scope withdrawal, production recovery UX or physical device-loss/migration evidence. Existing valid old authorizations at uninformed verifiers remain a risk. Independent review, C2–C7 and P1 gate outstanding.

## Cold-start and recovery boundary checkpoint — 2026-11-29
P1-09h.1 final head fbb60382f27c46c14c07a08bc43b2baf7823a106 passed 77/77 identity (46289545640), 230/230 integration (46289545645), six workflows and actual Chromium replacement cases 46289545603 / 46289545614; merged #53 (6f59314) under owner authorization. P1-08/R4a candidate: fresh isolated Chromium context with cache disabled and both known loopback application origins stopped; require both navigation failures and absent app controls, while previously authenticated loaded peers still ping and retrieve verified DNA. Root-loss policy documented as a proposed no-silent-recovery boundary; no runtime/key policy change. CI and actual R4a output pending. No autonomous cold start, independent physical provider or WAN evidence; a trusted available client artifact, independently verified pins and reachable rendezvous remain necessary. Root-loss continuity, physical C2–C7, independent review and legal review remain outstanding; P1 gate open. See ../experiments/P1-COLD-START-BOUNDARY.md and ../decisions/0007-root-loss-boundary.md. No independent acceptance or parent closure.
