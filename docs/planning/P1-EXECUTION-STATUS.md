# P1 execution handoff — 2026-11-29
Current: P1-09/P1-10 laboratory hardening. Main contains merged #25–#48 (f42f17ffb2e97b28f604f096704b69254f72051b). P1-09e.3b final head dcdbf07e22ec044ef2ab2c4ee7249a489c8bf8c3 passed 60/60 identity (46278071634), 201/201 integration (46278071614), all six workflows and two actual Chromium outbound withdrawal cases (46278071635 / 46278071681; authorized RTT 2.0/1.6 ms); merged #48 (f42f17f) under owner authorization. P1-09e.4 candidate: controlled one-sided gate overhead experiment comparing boundary-only, inbound, outbound and both gates in real Chromium/WebRTC/IndexedDB; two reversed-order repeats, 5 warm-ups and 20 measured pings per direction/config/repeat, 320 measured pings per harness, raw RTT and ledger check elapsed samples, exact expected check counts. CI and benchmark results pending. Next inspect actual benchmark JSON, count/latency results, exact-head workflows; durable names follow. Single physical host, sequential synthetic ping workload, no WAN, CPU/energy, memory, concurrent-session or throughput saturation benchmark. No production defaults, independent acceptance, global/instant revocation or physical C2–C7; P1 open. Branch protection disabled; independent/legal review open.
| Work | Observed evidence | Outstanding |
|---|---|---|
| P1-01–05 | Local identity/transport; #25/#26 merged; repeated R1 5/5 | Heterogeneous devices, profile signing acceptance, independent review |
| P1-06 | C2–C7 explicitly deferred by owner | LAN/WAN, NAT, lifecycle, relay; runbook retained |
| P1-07 | #27 merged; signed neighbor lookup and one-hop introductions, D1/D2 and selected D3/D5/D7 | D4, saved bootstrap, libp2p comparison, signed names, physical tests |
| G1/G2 | 45925149083; origin-off loaded peers and explicit cold-start failure | Full cold start |
| G3 | 45928936736 twice and 45931350914; verified DNA after Genesis departure | Independent devices, persistence beyond lab |
| G4/G4.2 | 45926535227, 47 unit tests; simulated placement and repair | Measured physical placement and churn |
| G5 | 45926770638, 45926770709; IndexedDB same-origin restore | Origin-independent storage, reboot, eviction |
| R1 | 45928936751 twice, 10/10; subsequent batches 5/5 | Root cause hypothesis not proven; long-term/WAN reliability |
| R2/R3 | 45930149983; fresh context, verified release, manual signaling baseline; expired/revoked/tampered inputs rejected | Durable user identity, independently authorized bootstrap |
| R5 | 45929930840; alternate-origin verified release retrieval | Release-key rotation, durable rollback state, independent hosting |
| R6 | 45930433168 and 45930433172; automatic SDP, direct link after mailbox shutdown | Preprovisioned mailbox and pins required |
| R7 / SR-05 | 45930674548; SR-05a/b verified 45966686505/45967572862, merged #34/#35 | Arbitrary WAN outage, live-session migration, independent control path |
| R8 / SR-03–04 | 45931273471, 45931350914; provider approval and local replay/withdrawal persistence verified in #31–#33 | Independently configured provider trust, rollback resistance, global revocation |
| R9 | Signed request/grant primitive; five new tests and all 80 unit tests passed (45931998829) | HTTPS offer acquisition verified (45932344875, 0.80 ms); dual-role HTTPS acquisition verified (4ee39d6; 82/82 unit tests, Chromium 45932732174, RTT 0.90 ms); provider discovery, independent hosting and full cold start remain open |
| P1-09/10/11 | Open; P1-10 author self-review started | SR-01 final fix verified in 45933079916/45933092320; SR-02 fixture and TLS regression verified (45933653165, 45933653053); see ../security/P1-PRELIMINARY-REVIEW.md. Independent review, identity recovery, physical evidence and legal review remain open |
| P2–P5 | Not started | Roadmap gates unchanged |
All runs above are lab evidence; physical hosts=1 for browser experiments. No issue closure. Preserve earlier failures: 45923719770, 45925804475, 45926535231, 45926772205, 45927712297 (4/5), 45927712195. Later successes do not erase failure evidence. See ../evaluation/runs/ and P1-KANBAN.md. Branch protection outstanding. No automatic trust, public deployment, or claim of zero infrastructure.
