# P1 critical-path acceptance dossier — 2026-11-30 UTC

Atlas, Workstream A. Baseline main 3c72ca10f60164078fc0f4deaa624ce4fbff8b01 (#60 integrated), six successful workflows. This is an advisory planning/evidence snapshot, not a replacement for canonical registry, independent assurance or owner acceptance.

| Gate dependency | Evidence now | Remaining decision or test | Lead / dependency |
|---|---|---|---|
| GOV-001 #3 / NET-002 #8: distribution and cold start | #54 exact 03e6e91 passed six workflows and R4a on one host: both known origins unavailable, fresh context fails, loaded peers retain verified DNA | Integrate #54 against current main, preserve historical failure records, fresh exact-head R4a; explicitly document trusted artifact and reachable rendezvous dependency. No autonomous cold-start claim. | Atlas coordinates existing #54 owner |
| ID-001 #4 / ID-002 #5: identity lifecycle | #53 verified local atomic device replacement, 77/77 identity and 230/230 integration premerge; signed name lookup and nonextractable origin-local persistence earlier | ADR-0007 owner disposition, root-loss boundary, physical device migration and independent crypto review; P2 profile signing interop remains separate | Atlas + Nova assurance; Kestrel P2 interface |
| NET-001 #6: connection matrix | #63 exact 501b854, 234/234 integration, 79/79 identity, six CI workflows, R1 5/5 on Chrome 158.0.8127.36; all 10 diagnostic samples usable | Owner decision for #63; physical C2–C7 heterogeneous LAN/WAN, NAT/relay, lifecycle and negative cases; no polling optimization without evidence | Atlas; owner provides consenting devices/authorized lab |
| SEC-001 #19 | Existing author threat review, bounded frames, discovery admission and local revocation; reciprocal incremental reviews | Independent threat/control-to-test assessment, residual-risk dispositions, identity/storage/transport interfaces; publication secret audit incomplete | Nova Q1, Atlas fixes under approved scope |
| EVAL-001 #21 | Repeated one-host browser and authorization measurements, exact-head evidence | Physical repeatability, realistic concurrency/bandwidth/memory/energy measurement; actual fallback wakeups remain unmeasured | Atlas + Nova |
| LEGAL-001 #23 | Preliminary governance risks only | Qualified review of consent, privacy, licensing and moderation; compute consent evidence later, no legal sign-off by agents | Owner + Nova, Meridian/Kestrel evidence |
| OPS-001 #22 | Partial signed alternate-origin artifact retrieval | Release compatibility, key rotation/rollback, recovery drill and incident policy; P5 completion remains separate | Atlas + Nova |

## Integration conflict assessment
Compared old #54 base 6f593144dcac95fce6f1b19958931444e4318f49 to current main using GitHub compare. #54 changes 18 paths; main added/modified eight paths since old base; sole changed-path intersection is README.md. This is NOT an actual merge preview or conflict-free guarantee. Preserve the F/F.1 quickstart, both historical and new evidence, and review #54's current-status reconciliations before a non-forced update. No #54 branch mutation until ownership coordinated; fresh candidate CI required. #63 and #62 are independently green but unmerged and need integrated-baseline checks.

## #63 evidence (actual GitHub logs)
Run 46330167443, job 141557912674, R1 attempts 5/5. Full harness ms 2213,681,882,872,859 (median 872). Initiator attach-to-ready ms 482,321,322,320,321 (median 321); first HELLO-to-ready 11,1,2,1,1 (median 1). Responder attach-to-ready 1,0,0,1,1; first HELLO-to-ready all rounded 0. Local clock only, not actual wire RTT; zeros are resolution-limited. Fallback wakeups null throughout. Unit run 46330167436 job 141557912519: 234/234; identity 46330168689 job 141557916710: 79/79. No failed/skipped/cancelled tests. Nova signed non-author review 7265508743. No production change.

## Physical test request
Keep existing P1-PHYSICAL-DEVICE-RUNBOOK.md and C2–C7 criteria. Owner to arrange two consenting heterogeneous devices, approved trusted HTTPS lab origin, two network classes and authorized STUN/TURN only where needed; no public deployment, no disabling security or committing SDP/IPs/credentials. For each feasible positive case retain at least five attempts and failed runs. Record browser/OS/device class, network class, candidate type if available, readiness/time, redacted RTT and cleanup. Mark unavailable equipment or network explicitly blocked. Independent acceptance remains required.

## Next integration decision
Resolve #54 ownership and update/retest against latest main; owner disposition of #62/#63 and ADR-0007; Nova independent P1 review and Kestrel/Meridian interface dependencies. Do not treat passing one-host CI, proposed recovery boundary, or this dossier as P1 acceptance. No parent closure or phase advancement.

— Atlas
