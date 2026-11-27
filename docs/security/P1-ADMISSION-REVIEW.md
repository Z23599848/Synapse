# P1 admission and abuse review — 2026-11-27
SEC-001 #19, NET-002 #8, SOC-002 #12. Author self-review, not independent security acceptance.
## Observed controls and gaps
PeerLab authenticates pinned fingerprints; DiscoveryNode attach requires an already ready link and limits concurrent and lifetime identities. SR-07b limits admitted inbound frames, bytes and work across reconnects in a node lifetime. Existing discovery counters and pending limits apply. Neither proves distinct people/devices nor prevents expensive WebRTC handshake attempts before attachment. New cheap fingerprints can exhaust shared lifetime capacity; local restart resets history. No global authority, no trust inferred from gossip.
## Candidate options (not approved production policy)
| Option | Benefit | Cost / residual |
|---|---|---|
| Explicit independently provisioned peer pins and local deny-by-default admission | Bounds who can attach; no mandatory central service | Manual onboarding, compromised trusted peer can consume quota |
| Invitation or scoped capability for admission | Delegated consent and bounded invitation scope | Issuer trust, expiry/replay persistence and revocation needed; invitation resale |
| Local time-window/token bucket and reserved capacity for approved peers | Limits sustained work and starvation within one node | Clock/retention and fairness decisions; identities remain cheap |
| Proof of work/stake | Raises some attack costs | Unequal device resources, battery cost, wealthy attackers, governance; not selected |
| Diversity by independent bootstrap sources | Reduces some correlated failures | Does not prove independent operators; privacy and topology risks |
## Next bounded experiment
After SR-07b CI and merge, test opt-in local pinned admission before DiscoveryNode attachment, default deny within restricted mode; denied identities must consume no discovery history; re-evaluate admission on inbound work and explicit local revocation; keep lab compatibility default until owner reviews production onboarding. No automatic admission by remote advertisement or proof of uniqueness. Consider pre-handshake gating separately because this boundary is after transport authentication. Evaluate rate windows/reserved capacity with controlled clock and multi-peer test; do not silently replace hard caps. Do not claim Sybil resistance or production fairness before independent review and physical evidence.

## Implementation checkpoint
SR-07b merged #38 after 126/126 and dedicated Chromium 45989294268. SR-07c candidate uses verified LabChannel binding plus independently configured synchronous policy, opt-in default deny, checks attachment and live/send/receive boundaries, explicit sweep closes revoked discovery links and preserves quota history. Five signed-signaling synthetic transport regressions passed, 131/131 (45990677769), all six workflows on 5d5dd6b. Dedicated three-tab Chromium 45996512388 passed; final 131/131 and all six workflows on 9a504cb; merged #39. SR-07d optional frame token buckets implemented as candidate in ../experiments/P1-FAIRNESS-REVIEW.md; final 138/138 transport (45997918288), six workflows and dedicated Chromium 45997918381 passed; merged #40. No production policy adoption. No production policy accepted.
