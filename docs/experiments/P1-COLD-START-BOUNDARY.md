# P1-08/R4a — fresh client cold-start boundary (candidate)
GOV-001 #3 / NET-002 #8 / OPS-001 #22 / EVAL-001 #21. Baseline #53 merged 6f59314. Test-only increment, not a production service or new dependency.
## Hypothesis and acceptance
Previously loaded authenticated peers can continue exchanging synthetic payloads when both known test app origins are unavailable, but a truly new browser without a client artifact and bootstrap cannot join via those origins. Extend returning-client-smoke.mjs after verified R2/R5 success. Stop alternate and confirm both primary/alternate fetches fail. Create isolated Chromium context with no transferred recovery data/pins, blank tabs, disable HTTP cache via CDP, navigate each known origin, require connection-refused and no identity control or r2 application state. Dispose fresh context. Existing connected peers must still ping, and requester must verify two DNA chunks through the remaining authenticated link. Record R4a case, RTT and both failed origins. No simulated network outage or physical provider claim. All six exact-head workflows and R4a JSON required. Negative outcome is an expected test pass, not proof of universal impossibility.
## Updated dependency inventory and dispositions
| Dependency | Existing evidence | Required condition / remaining gap |
|---|---|---|
| Client distribution | Signed alternate release R5/R2; origin-off loaded session G1 | Available independently trusted application artifact/secure context; no origin-free fresh browser guarantee |
| Lineage and release trust | Signed DNA, independently pinned genesis/network/release manifest | Trusted pin acquisition; update/rotation/durable rollback policy still open |
| Reachability / signaling | R6–R9 mailbox, signed route hints, explicit provider policy and coordinated failover | At least one reachable and authorized signaling path; no discovery from nothing; expiry and provider availability |
| NAT / relay | Host-only one-host tests | Actual WAN/STUN/TURN and heterogeneous devices deferred C2–C7 |
| Peer identity / names | Nonextractable keys, signed direct names and one-hop pinned lookup | Independently trusted fingerprints; root custody, physical migration and unseen withdrawals |
| Browser storage | Strict origin-local IndexedDB and public recovery bundles | Eviction, origin change and device loss not solved |
| User data / models | Synthetic DNA only, not full P2/P3 | Encrypted social storage, model delivery, compute consent and licence review later |
| Test harness | Node loopback HTTP/CDP | Test controller remains online; no independently hosted service evidence |
## Next gate disposition
Do not continue adding speculative P1 features to simulate away external constraints. Document trusted invitation/artifact/rendezvous as explicit prototype requirements. Owner must separately approve any changed P1 gate or deployment policy; physical C2–C7 are deferred, not waived. Independent review remains outstanding. P2 interface and test planning may overlap under ROADMAP, implementation follows applicable gate. No changes to requirement status.
