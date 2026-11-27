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
| Review | R7 route fallback | #3 #8 | 45930674548; preflight only |
| Review | R8 signed route discovery | #3 #8 | 45931273471 unit, 45931350914 real Chromium; no capability acquisition |
| Review | R9 authorized capability acquisition | #3 #8 | signed request/grant primitive; 80/80 unit tests 45931998829; HTTPS offer acquisition passed 45932344875; both-role HTTPS acquisition passed 45932732174; 82/82 unit tests 45932732183; independent provider and cold-start remain open |
| Review | SR-05a asymmetric preflight | #3 #6 #8 | merged #34, 99/99 and Chromium 45966686505 |
| Review | SR-05b mid-handshake retry | #3 #6 #8 | 107/107 and Chromium 45967572862; merged #35 |
| Review | SR-06a recovery freshness | #5 #8 #19 | 114/114, six workflows; merged #36 |
| In progress | SR-07a restricted metadata disclosure | #8 #12 #19 | six new unit cases; CI pending |
| Backlog | SR-07b resource and abuse controls | #8 #12 #19 | privacy review and browser integration pending |
| Backlog | Full cold start | #3 #8 | external bootstrap still required |
| Ready after prerequisite review | P1-09 identity recovery/revocation | #5 | design and review outstanding |
| Backlog | P1-10 security/benchmark, P1-11 legal | #19 #21 #23 | independent review, physical evidence, legal |
| Backlog | P2–P5 | #9–#18 #20 #22 | roadmap gates unchanged |
PR #28 merged dfdbdb9; PR #29 merged 97d3549 after all six workflows passed on 14f3b74. R9 remains bounded lab evidence; provider discovery and physical/independent review open.

Security checkpoint: SR-01 fixed and lab-verified, 84/84 unit tests and real Chromium passed; SR-02 server-side lease enforcement lab-verified (85/85, browser pass); PR #30 merged 727b65f. SR-03 six tests passed (91/91 transport suite, 45964461232); real Chromium bridge experiment passed (45964685598, 4.80 ms); PR #31 merged 4022c9e after all six final workflows passed. SR-03 bounded lab review; production trust and independent review remain open. SR-04a verified 93/93 and real Chromium (45965448334, 45965448332), merged #32 (4039470). SR-04b verified 94/94 and Chromium 45965999023, merged #33 (aa4d56c). SR-05a five tests passed (99/99, 45966475933); Chromium authenticated report exchange implemented; browser CI pending. SR-05b merged #35; SR-06a in progress and SR-07 open. See ../security/P1-PRELIMINARY-REVIEW.md. Physical tests remain deferred.

SR-05a merged #34 (07e5fad), all six workflows passed on 55c5e8d. SR-05b candidate is limited to explicit 410/503 signaling failure; no actual WAN outage recovery yet.

SR-05b merged #35 (74914c5), all six workflows passed on 46c193d; Chromium 45967572862 confirmed two fresh attempts and direct DNA. SR-06a recovery freshness candidate 34ad22b / a5c3849 pending CI.

SR-06a merged #36 (03a5f22), all six workflows passed on 87ed7c3. SR-07a candidate is opt-in restricted disclosure only; legacy lab mode remains default, no global privacy/anonymous networking claim.
