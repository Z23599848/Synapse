# P1 execution handoff — 2026-11-27
Current: P1-08/P1-10 laboratory hardening. Main contains merged #25–#36; latest confirmed 03a5f228b555d24695f5b961dbe699f86c81c7bb, six workflows on 87ed7c3 passed. SR-06a 114/114 (45979225197), existing Chromium reliability 45979225102 verified; specific injected-time regressions are unit tests. SR-07a on engineering/p1-metadata-disclosure: opt-in restricted mode for direct contact/route advertisements and one-hop responses, per-recipient synchronous approval, scoped withdrawal and endpoint snapshot; six unit cases added, CI pending. Next inspect CI and test restricted mode in Chromium, then SR-07b abuse/resource controls. Durable identity P1-09, physical C2–C7 (deferred), independent review, legal review and P1 gate remain open.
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
| R7 | 45930674548; two route selections, 0.70 ms RTT, direct link and DNA | Asymmetric availability, mid-handshake failure |
| R8 | 45931273471 (four unit cases), 45931350914 (three real Chromium tabs, origin off, two signed hints, withdrawal) | Hints not probed/authorized; remote cached hints expire, no global revocation |
| R9 | Signed request/grant primitive; five new tests and all 80 unit tests passed (45931998829) | HTTPS offer acquisition verified (45932344875, 0.80 ms); dual-role HTTPS acquisition verified (4ee39d6; 82/82 unit tests, Chromium 45932732174, RTT 0.90 ms); provider discovery, independent hosting and full cold start remain open |
| P1-09/10/11 | Open; P1-10 author self-review started | SR-01 final fix verified in 45933079916/45933092320; SR-02 fixture and TLS regression verified (45933653165, 45933653053); see ../security/P1-PRELIMINARY-REVIEW.md. Independent review, identity recovery, physical evidence and legal review remain open |
| P2–P5 | Not started | Roadmap gates unchanged |
All runs above are lab evidence; physical hosts=1 for browser experiments. No issue closure. Preserve earlier failures: 45923719770, 45925804475, 45926535231, 45926772205, 45927712297 (4/5), 45927712195. Later successes do not erase failure evidence. See ../evaluation/runs/ and P1-KANBAN.md. Branch protection outstanding. No automatic trust, public deployment, or claim of zero infrastructure.
