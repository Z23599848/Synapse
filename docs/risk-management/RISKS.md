# Initial risk register

Ratings are preliminary qualitative hypotheses, not measured probabilities. Owner: project owner until delegated.

| ID | Risk | Impact | Treatment / evidence |
|---|---|---|---|
| R01 | NAT/CGNAT or cold-start failure | High | connection matrix and explicit relay/bootstrap dependencies |
| R02 | mobile suspension/thermal/quotas | High | device lifecycle, cap and eviction tests |
| R03 | communication dominates tensor compute | High | local vs layer vs tensor experiments across RTT and bandwidth |
| R04 | churn/stragglers | High | lease, fault injection and recovery benchmark |
| R05 | malicious workers, Sybil and privacy leakage | Critical | security review, adversarial tests, restrict data |
| R06 | social abuse and moderation gaps | Critical | safety model and pilot gate |
| R07 | legal/store/licensing constraints | High | specialist review; explicit consent and licence inventory |
| R08 | compute economics unfavorable | High | cost per token incl. volunteer energy, relay and coordination |
| R09 | artifact availability or compromised updates | High | signed versioning, independent distribution, rollback drill |
| R10 | knowledge fragmentation / agent drift | Medium | traceability, evidence, PR review, stable IDs |

Track risk status, likelihood evidence, mitigation owner and acceptance in linked issues; do not mark mitigated without evidence.
