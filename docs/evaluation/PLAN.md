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
