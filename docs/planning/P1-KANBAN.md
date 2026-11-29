# P1 Kanban / To-Do snapshot — 2026-11-27
Versioned board, not native GitHub Projects. Parent issues remain canonical and open; Review means bounded lab evidence exists, not requirement acceptance.
| State | Work | Parent | Evidence / remaining |
|---|---|---|---|
| Review | P1-03–05 identity/transport | #4 #6 | merged #25/#26; independent review |
| Deferred | P1-06 physical C2–C7 | #6 | owner deferred, runbook retained |
| Review | P1-07 discovery | #8 | merged #27, D1/D2; D4, WAN, names and bootstrap remaining |
| Review | G1–G5 operator independence, DNA, placement, storage | #3 #6 | bounded lab evidence; physical and durable recovery limitations |
| Review | R1 repeated WebRTC | #6 | 10/10 two batches; later 5/5; physical review |
| Review | R2/R3/R5 return and signed delivery | #3 #8 #22 | 45930149983, 45929930840; independent hosting outstanding |
| Review | R6 automatic signaling | #3 #8 | 45930433172; preprovisioned mailbox/pins |
| Review | R7 route fallback | #3 #8 | 45930674548 baseline; later SR-05a/b merged |
| Review | R8 signed route discovery | #3 #8 | 45931273471 unit, 45931350914 real Chromium; no capability acquisition |
| Review | R9 authorized capability acquisition | #3 #8 | signed request/grant primitive; 80/80 unit tests 45931998829; HTTPS offer acquisition passed 45932344875; both-role HTTPS acquisition passed 45932732174; 82/82 unit tests 45932732183; independent provider and cold-start remain open |
| Review | SR-05a asymmetric preflight | #3 #6 #8 | merged #34, 99/99 and Chromium 45966686505 |
| Review | SR-05b mid-handshake retry | #3 #6 #8 | 107/107 and Chromium 45967572862; merged #35 |
| Review | SR-06a recovery freshness | #5 #8 #19 | 114/114, six workflows; merged #36 |
| Review | SR-07a restricted metadata disclosure | #8 #12 #19 | 120/120, six workflows, Chromium 45985353042; merged #37 |
| Review | SR-07b resource and abuse controls | #8 #12 #19 | 126/126, six workflows, Chromium 45989294268; merged #38 |
| Review | SR-07c independently pinned admission | #8 #12 #19 | 131/131, six workflows, Chromium 45996512388; merged #39 |
| Review | SR-07d rate and reservation | #8 #12 #19 | 138/138 transport, six workflows, Chromium 45997918381; merged #40 |
| Backlog | Full cold start | #3 #8 | external bootstrap still required |
| Review | P1-09a local identity persistence | #4 #5 #19 | 22/22 identity, 146/146 integration, six workflows, Chromium 46001513537; merged #41 |
| Review | P1-09b root-signed device authorization and possession | #5 #19 | 30/30 identity, 154/154 integration; all six workflows and dedicated Chromium 46005335201 passed; merged #42 |
| Review | P1-09c.1 local withdrawal/rotation ledger | #5 #19 | 38/38 identity, 162/162 integration, six workflows, Chromium 46013631751; merged #43 |
| Review | P1-09d scoped names and collision handling | #5 #8 #19 | 46/46 identity, 170/170 integration, six workflows, Chromium 46260173816; merged #44 |
| Review | P1-09e.1 device-authorized signaling | #5 #6 #19 | 53/53 identity, 177/177 integration, six workflows and two dedicated Chromium cases; merged #45 |
| Review | P1-09e.2 bounded live-session authorization | #5 #6 #19 | 60/60 identity, 184/184 integration, six workflows, two real Chromium cases; merged #46 |
| In progress | P1-09e.3a inbound application authorization | #5 #6 #19 | eight unit cases and dedicated browser case; CI pending |
| Backlog | Outbound authorization, performance and durable names | #5 #8 #19 | separate work |
| Backlog | P1-10 security/benchmark, P1-11 legal | #19 #21 #23 | independent review, physical evidence, legal |
| Backlog | P2–P5 | #9–#18 #20 #22 | roadmap gates unchanged |
PR #28 merged dfdbdb9; PR #29 merged 97d3549 after all six workflows passed on 14f3b74. R9 remains bounded lab evidence; provider discovery and physical/independent review open.

Security checkpoint (current; historical run details remain in evaluation/runs and experiment records): SR-01/02 merged #29/#30 (84/85 tests); SR-03 merged #31 (91/91; Chromium 45964685598); SR-04a/b merged #32/#33 (93/94; Chromium 45965448332/45965999023); SR-05a/b merged #34/#35 (99/107; Chromium 45966686505/45967572862); SR-06a merged #36 (114/114; existing browser matrix passed). SR-07a merged #37 (120/120, six workflows, dedicated Chromium 45985353042). SR-07b verified 126/126 and Chromium 45989294268; merged #38. SR-07c final 131/131, six workflows and dedicated Chromium 45996512388 passed; merged #39. SR-07d final 138/138 transport, six workflows and Chromium 45997918381 passed; merged #40. P1-09a final 22/22 identity, 146/146 integration (includes identity), six workflows and Chromium 46001513537 passed; merged #41. P1-09b final exact head 379912146afb8ed2beedbb6e7bafa70981e60bfb: 30/30 identity (46005335202), 154/154 integration including identity (46005335162), all six workflows and dedicated four-context Chromium 46005335201 passed; merged #42 (70f5d8b). Prior harness failure 46004815679 retained. P1-09c.1 final head b7e8546e1a7cede7e670fdcc720da433c191304a passed 38/38 identity (46013631715), 162/162 integration including identity (46013631713), all six workflows and dedicated real IndexedDB Chromium 46013631751; merged #43 (86f998c).; full fairness and production onboarding remain. All evidence bounded to laboratory scope; independent review, durable identity, production privacy policy, cold start and physical C2–C7 remain open. See ../security/P1-PRELIMINARY-REVIEW.md and ../evaluation/runs/.

P1-09d candidate: root-signed scoped names and bounded volatile collision table, eight new unit cases and dedicated Chromium name exchange added; exact-head CI pending. No global name uniqueness, durable name history, discovery propagation or name-based transport authorization.

P1-09d exact head d2fccb25ff08c70388137d500522b5e7d6171922 passed 46/46 identity (46260173692), 170/170 integration (46260173755), six workflows and dedicated Chromium 46260173816; merged #44 (d07bcc1) after explicit owner authorization. Prior browser coverage omission at 00ee2db corrected baa426c. P1-09e.1 final reconciliation head ff18c587cb39c1b4c5515aabcdb5717524970903 passed 53/53 identity (46265883384), 177/177 integration (46265883376), six workflows and actual Chromium transport cases 46265883432 and 46265883369; merged #45 (db60682) under owner authorization.

P1-09e.1 final reconciliation head ff18c587cb39c1b4c5515aabcdb5717524970903 passed 53/53 identity (46265883384), 177/177 integration (46265883376), six workflows and actual Chromium transport cases 46265883432 and 46265883369; merged #45 (db60682) under owner authorization. P1-09e.2 final head 4d4e2b1d21b19298f09def23e2664a09c4c5dacf passed 60/60 identity (46271842472), 184/184 integration (46271842495), six workflows and two visible Chromium idle withdrawal cases (46271842402 / 46271842382; local 203/203 ms, remote 205/204 ms, one physical host); merged #46 (e9d60ef) under owner authorization. No per-frame enforcement, instantaneous or global revocation, durable name history, production acceptance or independent review. Browser throttling, suspension, uncancellable storage work and explicit API check concurrency remain limitations; physical C2–C7 deferred, P1 gate open.

P1-09e.2 final head 4d4e2b1d21b19298f09def23e2664a09c4c5dacf passed 60/60 identity (46271842472), 184/184 integration (46271842495), six workflows and two visible Chromium idle withdrawal cases (46271842402 / 46271842382; local 203/203 ms, remote 205/204 ms, one physical host); merged #46 (e9d60ef) under owner authorization. P1-09e.3a candidate: opt-in serial inbound application-frame authorization gate (PING/PONG/DISCOVERY), exact current persistent device certificate on dispatch, 8 frames/32768 bytes including active frame, one inbound check at a time, 100–2000 ms check deadline, close on failure or overflow. Eight new transport unit cases and real Chromium incoming ping withdrawal case; exact-head CI pending. No outbound per-frame gate, HELLO authorization gate, automatic global propagation, instantaneous revocation or atomicity with downstream asynchronous work. Other checks may overlap the ingress gate, browser suspension delays checks, storage calls cannot be cancelled. No independent acceptance, production performance claim or physical C2–C7; P1 remains open.
