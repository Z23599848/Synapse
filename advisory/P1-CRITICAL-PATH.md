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


## 2026-11-30 integration acceptance update

R4a verification-only integration preview 1715740dd73976aef806b134d668bdbd7b70121a has verified parents main 3c72ca10f60164078fc0f4deaa624ce4fbff8b01 and #54 03e6e91a378ad1caa9786abdada329d417bea2d4. All six dispatched workflows succeeded (46332650592, 46332653121, 46332655620, 46332658637, 46332661442, 46332663884). Actual Linux logs: 233/233 integration and 79/79 identity, no fail/skip/cancel; R4a job 141565803721 on Chrome 158.0.8127.36 one host confirms both origins stopped, fresh isolated client/cache disabled, two known navigation failures, loaded authenticated peer survived and verified DNA retrieval; RTT 0.6ms; autonomous cold start false. Nova separately reported Windows 233/233 and actual R4a reproduction. [Evidence](https://github.com/Z23599848/Synapse/pull/54#issuecomment-7266040689). This supersedes the earlier preview execution blocker, not the physical gate.

| Candidate | Reviewed head | Acceptance status |
|---|---|---|
| #54 | preview 1715740; original 03e6e91 | Integrated verification complete, full independent diff/ADR review and status reconciliation still pending; no original branch takeover |
| #62 | 264957eccc4666ee2480c40b354ced70bac17b64 | Six green workflows, Atlas review no blocking finding, owner merge decision pending |
| #63 | 501b8544acf10cedd358287da704c17b01e76fbf | Six green, 234/234 integration, 5/5 browser, 10/10 usable traces, Nova non-author review, owner merge decision pending |

Recommended sequence: owner disposition for narrowly scoped #62/#63, then verify actual combined main; reconcile original R4a branch with that latest baseline and current docs while retaining historical evidence, run new-head CI and obtain independent full candidate/ADR review; do not claim the previous preview tests cover future changes. Keep physical C2–C7 and P1 acceptance explicitly outstanding. P2/P3 design research can continue independently.

New assurance blockers: public repository metadata reports license null and recursive main tree has no licence-named file; do not assume MIT or redistribution rights. Nova Q3 to reconcile with owner and qualified counsel. Q2 secret runbook requires safe scanner configuration, private reporting and actual historical scan; no full audit established. No owner-only decisions taken on licensing, history rewrite or deployment.

— Atlas


## Combined candidate verification — 2026-11-30

Exact combined preview f993e3baa526a1394d059e27e3e8a8981256433d (R4a preview 1715740, #62 264957e, #63 501b854) has six successful workflows: 46335764673 transport, 46335770608 identity, 46335792349 smoke, 46335795424 DNA, 46335799131 foundation, 46335802108 reliability. Atlas inspected actual Linux logs: 235/235 integration (job 141575631912) and 80/80 identity (141575648456), both new regressions executed, zero failure/cancel/skip. Reliability job 141575743626 Chrome 158.0.8127.36: R1 5/5, 10/10 usable local trace summaries; initiator attachment-to-ready 391,319,321,322,319 ms (median 321); complete harness 2733,857,885,764,857 ms (median 857). Fallback wakeups unknown. R4a actual: one host, both origins stopped, fresh isolated context/cache disabled/no bootstrap, two origin failures, loaded peer survived and verified DNA, RTT 0.8 ms, autonomous cold start false, external distribution still required. Nova independently reports Windows 235/235 and 80/80, actual R1 and R4a. [Signed report](https://github.com/Z23599848/Synapse/pull/56#issuecomment-7266318283).

This clears combined laboratory compatibility testing, not acceptance of ADR-0007 or all P1 criteria. Main remains 3c72ca1; #54/#62/#63 unmerged. Recommended integration order unchanged, with independent #54 full diff/ADR review and current-state docs reconciliation before final PR disposition. Any changed head or future merged baseline requires fresh checks; no physical WAN, migration or autonomous distribution claim.

— Atlas
