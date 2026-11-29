# P1 engineering work sequence (proposed)
Parent issues are canonical; this is a finer-grained execution checklist, not an additional duplicate backlog. Dependencies and gate remain in registry and ROADMAP. P0 baseline review completed; P1 lab implementation is underway. This checklist retains acceptance criteria; current evidence is in P1-EXECUTION-STATUS.md and P1-KANBAN.md.

| Task ID | Parent | Deliverable | Depends on | Acceptance |
|---|---|---|---|---|
| P1-01 | #4 ID-001 | Browser capability matrix, candidate identity suite | P0 | secure-context/key-generation capability on target browsers documented |
| P1-02 | #4 ID-001 | Identity envelope and peer-ID spec + review | P1-01 | exact byte encoding, key pinning, replay and limits specified |
| P1-03 | #4 ID-001 | Identity module and negative fixtures | P1-02 | sign/verify, tamper, wrong-key, expiry and replay tests pass with evidence |
| P1-04 | #6 NET-001 | Local WebRTC signaling design | P1-02 | explicit offer/answer, ICE modes, authentication and dependency inventory |
| P1-05 | #6 NET-001 | Bounded transport/ping experiment | P1-03, P1-04 | synthetic message exchange and fail-closed behavior |
| P1-06 | #6 NET-001 | Two-device LAN/WAN experiments | P1-05 | C1–C7 executed or explicitly blocked; evidence recorded |
| P1-07 | #8 NET-002 | Discovery design and cold-start comparison | P1-06 | bootstrap alternatives and reachability constraints documented |
| P1-08 | #3 GOV-001 | Runtime dependency shutdown experiment | P1-07 | new/returning peer outcomes and every infrastructure dependency listed |
| P1-09 | #5 ID-002 | Recovery and revocation design | P1-02 | name collision, key loss and recovery threat analysis |
| P1-10 | #19 SEC-001 / #21 EVAL-001 | Security and benchmark review | P1-02, P1-06 | independent review, residual risks and reproducible records |
| P1-11 | #23 LEGAL-001 | Preliminary consent, data and licence review | P0 | candidate obligations and questions recorded; final review after CMP-001 evidence |

Cross-cutting SEC-001/EVAL-001 and preliminary legal research can begin before their final gate; no release sign-off implied. Do not close parent issues merely because this design is complete. Split into new issues only when ownership and interface boundaries justify it, keeping traceability current.

P1-08 checkpoint: R2–R8 lab evidence verified through d47f4dc. Next bounded task R9 (proposed): capability acquisition for discovered route hints, with independently approved peer/provider policy, expiry, replay/consent tests and real-browser evidence. No new requirement ID; map to GOV-001/NET-002 and retain all existing acceptance. Asymmetric/mid-handshake failover and full cold start remain separate open cases. P1-06 remains owner-deferred, not passed; P1-09 follows prerequisite review.

P1-09c.1 final head b7e8546e1a7cede7e670fdcc720da433c191304a passed 38/38 identity (46013631715), 162/162 integration including identity (46013631713), all six workflows and dedicated real IndexedDB Chromium 46013631751; merged #43 (86f998c). P1-09d candidate: root-signed scoped names and bounded volatile collision table, eight new unit cases and dedicated Chromium name exchange added; exact-head CI pending. No global name uniqueness, durable name history, discovery propagation or name-based transport authorization. See ../experiments/P1-SCOPED-NAMES.md for exact limits and acceptance. No independent acceptance, global revocation, actual device migration, root-loss recovery, or transport enforcement. Physical C2–C7 deferred; P1 gate remains open.

## Evidence checkpoint — 2026-11-29
P1-09d exact head d2fccb25ff08c70388137d500522b5e7d6171922 passed 46/46 identity (46260173692), 170/170 integration (46260173755), six workflows and dedicated Chromium 46260173816; merged #44 (d07bcc1) after explicit owner authorization. Prior browser coverage omission at 00ee2db corrected baa426c. P1-09e.1 final reconciliation head ff18c587cb39c1b4c5515aabcdb5717524970903 passed 53/53 identity (46265883384), 177/177 integration (46265883376), six workflows and actual Chromium transport cases 46265883432 and 46265883369; merged #45 (db60682) under owner authorization. No independent acceptance, global revocation, name-based trust, physical migration, root-loss recovery or production acceptance. Physical C2–C7 deferred; P1 gate open.

## Live authorization checkpoint — 2026-11-29
P1-09e.1 final reconciliation head ff18c587cb39c1b4c5515aabcdb5717524970903 passed 53/53 identity (46265883384), 177/177 integration (46265883376), six workflows and actual Chromium transport cases 46265883432 and 46265883369; merged #45 (db60682) under owner authorization. P1-09e.2 candidate: opt-in periodic device authorization monitor, initial deadline, fixed timer bounds, one periodic check in flight, close on denial/timeout, timer cleanup and no late reopening. Seven new unit cases and idle real-WebRTC/IndexedDB withdrawal case added. Exact-head CI pending. No per-frame enforcement, instantaneous or global revocation, durable name history, production acceptance or independent review. Browser throttling, suspension, uncancellable storage work and explicit API check concurrency remain limitations; physical C2–C7 deferred, P1 gate open.
