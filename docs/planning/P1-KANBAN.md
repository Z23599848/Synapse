# P1 Kanban / To-Do snapshot
Versioned view, not a native GitHub Projects board. Canonical parent issues and requirements remain open; this view distinguishes lab evidence from acceptance. 22 open issues verified on 2026-11-27.
| State | Work | Parent | Evidence / remaining |
|---|---|---|---|
| Review | P1-03–05 identity/transport | #4 #6 | merged #25 #26, lab tests; independent review |
| Deferred | P1-06 physical C2–C7 | #6 | owner deferred, runbook retained |
| Review | P1-07 discovery | #8 | merged #27, D1/D2 lab; remaining D4, WAN, bootstrap |
| Review | G1/G2 origin shutdown | #3 | 45925149083 passed, loaded sessions only |
| Review | G3 real browser DNA | #3 #6 | prior failure retained; 45928936736 passed twice on aeb3d0b |
| Review | G4/G4.2 placement/repair | #3 | 47 unit tests passed 45926535227; simulated links |
| Review | G5 persistent DNA | #3 | 49 unit tests and Chromium 45926770709 passed; no device reboot/origin loss |
| Review | WebRTC reliability | #6 | HELLO ordering/open-state candidate; 10/10 across two batches 45928936751, one host |
| Design / next | Returning client and independent delivery R2–R5 | #3 #8 #22 | P1-RETURNING-CLIENT.md; design only, cold-start limits remain |
| Ready after prerequisite review | P1-09 identity recovery/revocation | #5 | design only; independent review needed |
| Backlog | P1-10 security/benchmark | #19 #21 | independent review, physical evidence |
| Backlog | P1-11 legal | #23 | preliminary review |
| Backlog | P2–P5 | #9–#18 #20 #22 | roadmap gates unchanged |
Native Kanban availability unverified; use versioned board and issue map; do not close parent issues from partial lab results.

Returning-client update: owner reaffirmed C2–C7 physical deferral. R2/R3 portable recovery validation and fresh manually signaled session preparation implemented (b3fc93c, 9b4f4bb, CI 14332ff); test results pending until verified. Full browser return after origin shutdown, independent delivery and durable rendezvous remain open. See P1-RETURNING-CLIENT.md. No issue closure or merge.

Independent distribution update (R5, #3/#22): signed portable release verification and two-loopback-origin delivery drill implemented in f61917c and bac2483; CI f7eeef0, run 45929930840. Five new tests cover exact file verification, integrity and trust failures, rollback/protocol checks, path/size caps and alternate-origin retrieval after primary shutdown. This is not execution or network rejoin. Verify CI result and preserve evidence before acceptance. Next: trusted browser relaunch and manual rejoin with a live bootstrap; independent distribution across real hosts and durable release trust remain open. Physical C2–C7 deferred. No issue closure or merge.

Integrated returning-client experiment: Chromium relaunch from a verified alternate-origin release and fresh manually signaled rejoin with the live bootstrap implemented (a37a1f6, CI f4e7530, run 45930149983). Includes explicit no-bootstrap rejection, expired/revoked/corrupted recovery rejection and fresh retrieval of two DNA chunks. Await observed CI outcome; no claim of completed R2 or operator independence until logs reviewed. Physical C2–C7 remain deferred; automatic rendezvous and independent physical delivery remain open. No merge.

Automatic rendezvous R6 (#3/#8): proposed ADR-0006, browser client 94ccfad, test-only capability-scoped mailbox daa1da2, real Chromium integration ec139ba, regression tests 9ad53da; CI 8d22735. Rejoin test requires automatic SDP exchange, then mailbox shutdown, direct ping and DNA verification. Run 45930433172 and transport 45930433168 pending verification. Preprovisioned known mailbox/capabilities and peer pins remain a dependency, autonomous peer discovery/federation not proven. No merge or public deployment; physical C2–C7 deferred.

R7 verified: all six workflows on a92c815 passed; 45930674548 confirmed initial and returning route fallback, 0.70 ms RTT, direct link after mailbox shutdown and two DNA chunks. R8 next: signed public route hints and one-hop unknown-peer lookup over an existing authenticated link implemented (51d18e9, a0eefcf, f5904f5, a275f12; CI ed573b3). Four tests added, results pending. See P1-ROUTE-DISCOVERY.md. Discovered routes are untrusted hints, not usable mailbox capabilities. Withdrawals stop current forwarding by direct neighbor; cached hints at a remote querier may survive until TTL, not global revocation. Real browser integration, capability acquisition, independent providers and cold start remain open. Physical C2–C7 deferred; no merge.

R8 unit evidence: all four new cases passed, 45931273471. Real Chromium R8 test added to existing smoke suite d47f4dc (run 45931350914): origin offline, A learns C's two signed route hints via B before A–C connection, no implicit trust, withdrawal stops forwarding. Browser result pending until inspected. No automatic probing, capability acquisition, or full cold-start discovery; physical cases deferred and no merge.
