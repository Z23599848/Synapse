# Verification and validation plan v0.1

For each requirement, record requirement ID -> issue/work ID -> PR/commit -> test ID -> run artifact -> result -> reviewer. Methods: inspection, analysis, demonstration, test. Separate verification (meets specified behavior) from validation (useful/safe for actual stakeholders).

## Experiment matrix
Reference single device, then two browsers (desktop/mobile), then 4/8/16 simulated or physical peers as feasible. Record real vs simulated clearly. Test LAN and WAN, configurable RTT/bandwidth/loss, background/foreground, battery/charging, device churn and malformed results. Use pinned model/tokenizer hashes, quantization, prompt set (synthetic), context length, seed/sampling config, warm/cold cache, browser/OS/device and GPU. Repeat runs (proposed minimum 5 measured repeats); report median and tail percentiles with sample counts; no claims from a single demo.

| Metric | Unit / definition |
|---|---|
| TTFT | ms from submitted prompt to first token |
| Decode speed | generated tokens/s, exclude prefill; report total latency too |
| Correctness | reference logits tolerance, token agreement with deterministic sampling; tolerance model-specific TBD |
| Communication | sent+received bytes/token and synchronization time |
| Resource | peak memory bytes, energy Wh/token where instrumented, thermal throttling |
| Reliability | success rate, dropout recovery time, failure reason |
| Availability | successful retrieval over defined interval and churn |
| Economics | £/1M tokens incl. relay, compute, volunteer energy and coordination; report assumptions |

## Gates
P0: every requirement has verification method and a work mapping, decisions marked proposed, docs reviewed. P1: reproducible peer connectivity with explicit dependencies. P2: social interoperability/abuse checks. P3: reference comparison, consent revocation and failure tests. P4: scalability only when controlled comparison demonstrates benefit. P5: independent security/privacy/safety/licensing review and owner sign-off. Production quantitative targets remain TBD until baseline and owner review. Laboratory evidence exists in runs/; current P1 checkpoint and limitations are in ../planning/P1-EXECUTION-STATUS.md. R1 handshake target 5/5 is a bounded lab criterion, not a production SLA. R2–R8 distinguish returning-client recovery, signed artifact delivery, automatic signaling, route failover and signed hint discovery from full cold-start, physical WAN and security acceptance.

Evidence format: run ID, UTC timestamp, requirement/work IDs, commit, environment, commands, raw artifacts, measured values, expected vs actual, pass/fail/blocked, limitations and reviewer. Never commit private prompts/keys.

P1-09a bounded identity experiment: explicit provision, pinned reopen, keypair proof, missing/corrupt/wrong pin denial, duplicate/concurrent provisioning, final consent and nonextractability. Identity unit tests use real WebCrypto and simulated storage; real Chromium must independently verify IndexedDB serialization, same-origin tab reopen, cross-origin isolation and concurrent add. See ../experiments/P1-IDENTITY-PERSISTENCE-DESIGN.md. No physical device-loss or migration acceptance.

P1-09a initial unit evidence: 22/22 identity, 146/146 integration (includes identity), six workflows passed on 05ac019. Dedicated real IndexedDB experiment added, pending CI. P1-09b proposed isolated root-signed device authorization and proof-of-possession tests; no implementation or recovery acceptance yet.

P1-09a final actual IndexedDB Chromium 46001513537 and all six workflows passed; merged #41. P1-09b isolated device certificate/proof candidate: verify root pin, scope, canonical fields, time, one-shot challenge, replacement device, consent, tamper and key substitution with actual WebCrypto; dedicated independent-context Chromium after unit CI. No full recovery or transport acceptance.

P1-09b initial actual WebCrypto tests passed: identity 30/30, integration 154/154 including identity, six workflows on e1b587a. Dedicated four-context Chromium pending. P1-09c.1 proposal adds signed withdrawal, monotonic durable ledger, stale/equal-conflict rejection, local reauthorization and proof-time rechecks; no implementation or global revocation acceptance yet.

P1-09b final-head browser failed 46004815679 (test harness seq reference), fixed; retry pending. P1-09c.1 dependent implementation eight actual WebCrypto/simulated storage cases pending CI; dedicated actual IndexedDB close/reopen, concurrent conflict and proof-time withdrawal remain required before merge. No parent closure.

## Current evidence checkpoint — 2026-11-27
P1-09b final exact head 379912146afb8ed2beedbb6e7bafa70981e60bfb: 30/30 identity (46005335202), 154/154 integration including identity (46005335162), all six workflows and dedicated four-context Chromium 46005335201 passed; merged #42 (70f5d8b). Prior harness failure 46004815679 retained. P1-09c.1 final head b7e8546e1a7cede7e670fdcc720da433c191304a passed 38/38 identity (46013631715), 162/162 integration including identity (46013631713), all six workflows and dedicated real IndexedDB Chromium 46013631751; merged #43 (86f998c). No independent acceptance, global revocation, actual device migration, root-loss recovery, or transport enforcement. Physical C2–C7 deferred; P1 gate remains open.

P1-09c.1 final head b7e8546e1a7cede7e670fdcc720da433c191304a passed 38/38 identity (46013631715), 162/162 integration including identity (46013631713), all six workflows and dedicated real IndexedDB Chromium 46013631751; merged #43 (86f998c). P1-09d candidate: root-signed scoped names and bounded volatile collision table, eight new unit cases and dedicated Chromium name exchange added; exact-head CI pending. No global name uniqueness, durable name history, discovery propagation or name-based transport authorization. See ../experiments/P1-SCOPED-NAMES.md for exact limits and acceptance. No independent acceptance, global revocation, actual device migration, root-loss recovery, or transport enforcement. Physical C2–C7 deferred; P1 gate remains open.

## Evidence checkpoint — 2026-11-29
P1-09d exact head d2fccb25ff08c70388137d500522b5e7d6171922 passed 46/46 identity (46260173692), 170/170 integration (46260173755), six workflows and dedicated Chromium 46260173816; merged #44 (d07bcc1) after explicit owner authorization. Prior browser coverage omission at 00ee2db corrected baa426c. P1-09e.1 final reconciliation head ff18c587cb39c1b4c5515aabcdb5717524970903 passed 53/53 identity (46265883384), 177/177 integration (46265883376), six workflows and actual Chromium transport cases 46265883432 and 46265883369; merged #45 (db60682) under owner authorization. No independent acceptance, global revocation, name-based trust, physical migration, root-loss recovery or production acceptance. Physical C2–C7 deferred; P1 gate open.

## Live authorization checkpoint — 2026-11-29
P1-09e.1 final reconciliation head ff18c587cb39c1b4c5515aabcdb5717524970903 passed 53/53 identity (46265883384), 177/177 integration (46265883376), six workflows and actual Chromium transport cases 46265883432 and 46265883369; merged #45 (db60682) under owner authorization. P1-09e.2 final head 4d4e2b1d21b19298f09def23e2664a09c4c5dacf passed 60/60 identity (46271842472), 184/184 integration (46271842495), six workflows and two visible Chromium idle withdrawal cases (46271842402 / 46271842382; local 203/203 ms, remote 205/204 ms, one physical host); merged #46 (e9d60ef) under owner authorization. No per-frame enforcement, instantaneous or global revocation, durable name history, production acceptance or independent review. Browser throttling, suspension, uncancellable storage work and explicit API check concurrency remain limitations; physical C2–C7 deferred, P1 gate open.

## Inbound authorization checkpoint — 2026-11-29
P1-09e.2 final head 4d4e2b1d21b19298f09def23e2664a09c4c5dacf passed 60/60 identity (46271842472), 184/184 integration (46271842495), six workflows and two visible Chromium idle withdrawal cases (46271842402 / 46271842382; local 203/203 ms, remote 205/204 ms, one physical host); merged #46 (e9d60ef) under owner authorization. P1-09e.3a candidate: opt-in serial inbound application-frame authorization gate (PING/PONG/DISCOVERY), exact current persistent device certificate on dispatch, 8 frames/32768 bytes including active frame, one inbound check at a time, 100–2000 ms check deadline, close on failure or overflow. Eight new transport unit cases and real Chromium incoming ping withdrawal case; exact-head CI pending. No outbound per-frame gate, HELLO authorization gate, automatic global propagation, instantaneous revocation or atomicity with downstream asynchronous work. Other checks may overlap the ingress gate, browser suspension delays checks, storage calls cannot be cancelled. No independent acceptance, production performance claim or physical C2–C7; P1 remains open.
