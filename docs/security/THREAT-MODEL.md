# Threat model — initial STRIDE-style analysis

Assets: private social content, identity keys, compute consent, model artifacts, prompts/activations, results, device resources, availability and release signing keys. Trust boundaries: local UI/storage, browser/OS, peers and relays, model supplier, repository/update infrastructure. Assume arbitrary peers can be malicious, Sybil identities cheap, and devices disconnect.

| Threat | Candidate control | Residual / test |
|---|---|---|
| Identity spoof/replay | signed records, challenge, sequence/expiry | key theft and recovery drills |
| Malicious worker/results | pinned model hashes, bounded jobs, reference comparison, selective redundant checks | Byzantine correctness not solved; inject wrong results |
| Prompt/activation leakage | no private inputs to untrusted workers by default; explicit disclosure | worker sees its inputs; privacy research needed |
| Resource theft/DoS | explicit opt-in, limits, backpressure, deadlines, revocation | battery/thermal/network tests |
| Sybil/eclipse | peer diversity, rate limits, bootstrap redundancy | adversarial discovery simulation |
| Storage tamper/loss | E2EE, integrity hashes, replica policy | corruption, eviction and offline tests |
| Abuse/stalking/spam | blocking, rate limits, controlled discovery, reporting | moderation and safety review before pilot |
| Supply-chain compromise | pin reviewed dependencies/models, signed releases, rollback | update and compromise drills |

No custom cryptography or arbitrary remote execution. Data minimization; synthetic fixtures. Record residual risk, owner and verification in risk register. Public pilot blocked until critical issues resolved and reviewed.

## P1 laboratory review checkpoint
See [P1 preliminary security review](P1-PRELIMINARY-REVIEW.md) for identified authorization freshness, bearer lifetime, provider trust, replay persistence, routing and metadata risks. This is author self-review only; independent security assessment and physical evidence remain outstanding. No production approval.
