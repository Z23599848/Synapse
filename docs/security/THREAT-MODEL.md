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

## SR-07 metadata boundary
Authenticated neighbors may learn graph edges and public route URLs; an approved provider sees capability requests, role tokens, SDP and connection metadata. SR-07a restricts honest-node contact/route disclosure by local recipient policy in opt-in mode; does not conceal transport addresses, traffic timing, records already received, or prevent malicious recipients forwarding them. Existing lab mode is unchanged. SR-07b resource and Sybil/abuse controls, independent privacy review and production policy adoption remain open. See ../experiments/P1-METADATA-DISCLOSURE.md.

SR-07a lab verified and merged #37. SR-07b candidate bounds cumulative inbound discovery work and identity history across reconnects and all dispatch types. Cheap new fingerprints can still exhaust shared capacity; lower-layer and time-based rate limits, diversity and admission fairness require separate evaluation. No production availability or Sybil resistance claim.

SR-07b verified and merged #38. SR-07c candidate adds restricted local admission after authenticated signaling; unauthorized identities cannot consume discovery history, observed local denial closes the affected discovery channel. Compromised approved keys, pre-handshake cost, lifetime quota exhaustion and global revocation remain residual risks. No Sybil-proof or independent acceptance claim.

SR-07c verified and merged #39. SR-07d candidate bounds frame-rate bursts per fingerprint and isolated local class without removing lifetime, byte or concurrency caps. Reserved rate capacity is not a lifetime reservation; approved peers can still exhaust shared hard quotas, and rate rejection may disconnect. No proof of unique identity, pre-handshake protection or independent security acceptance.

P1-09a candidate persists one nonextractable ECDSA P-256 identity in same-origin IndexedDB, requires independent fingerprint on reopen and validates public key and private-key correspondence. No export or replacement; explicit consent. Same-origin script compromise can still use stored keys; deletion, eviction, profile loss and origin change can lose identity. No device-loss recovery, hardware isolation or global revocation assurance.

P1-09a lab verified and merged #41 (actual IndexedDB 46001513537). P1-09b candidate separates pinned root and device keys, verifies signed scoped authorization and fresh device possession proof with single-use verifier challenge. Unsigned challenge is not verifier authentication and must use an independently trusted context. Issuing a new certificate does not revoke prior certificates; no durable rollback ledger, root recovery or transport integration. Same-origin scripts can use keys; root compromise breaks trust. Independent review remains open.

P1-09c.1 dependent candidate stores non-expiring observed signed withdrawal history, rejects stale or conflicting authorization and checks exact current state at proof boundaries. Offline unseen updates, malicious origin-local rollback, compromised root, scope-specific revocation, existing sessions and post-check races remain residual. No global revocation or independent acceptance. Upstream browser failure 46004815679 retained; correction pending retry.

## Current evidence checkpoint — 2026-11-27
P1-09b final exact head 379912146afb8ed2beedbb6e7bafa70981e60bfb: 30/30 identity (46005335202), 154/154 integration including identity (46005335162), all six workflows and dedicated four-context Chromium 46005335201 passed; merged #42 (70f5d8b). Prior harness failure 46004815679 retained. P1-09c.1 final head b7e8546e1a7cede7e670fdcc720da433c191304a passed 38/38 identity (46013631715), 162/162 integration including identity (46013631713), all six workflows and dedicated real IndexedDB Chromium 46013631751; merged #43 (86f998c). No independent acceptance, global revocation, actual device migration, root-loss recovery, or transport enforcement. Physical C2–C7 deferred; P1 gate remains open.

P1-09c.1 final head b7e8546e1a7cede7e670fdcc720da433c191304a passed 38/38 identity (46013631715), 162/162 integration including identity (46013631713), all six workflows and dedicated real IndexedDB Chromium 46013631751; merged #43 (86f998c). P1-09d candidate: root-signed scoped names and bounded volatile collision table, eight new unit cases and dedicated Chromium name exchange added; exact-head CI pending. No global name uniqueness, durable name history, discovery propagation or name-based transport authorization. See ../experiments/P1-SCOPED-NAMES.md for exact limits and acceptance. No independent acceptance, global revocation, actual device migration, root-loss recovery, or transport enforcement. Physical C2–C7 deferred; P1 gate remains open.

## Evidence checkpoint — 2026-11-29
P1-09d exact head d2fccb25ff08c70388137d500522b5e7d6171922 passed 46/46 identity (46260173692), 170/170 integration (46260173755), six workflows and dedicated Chromium 46260173816; merged #44 (d07bcc1) after explicit owner authorization. Prior browser coverage omission at 00ee2db corrected baa426c. P1-09e.1 final reconciliation head ff18c587cb39c1b4c5515aabcdb5717524970903 passed 53/53 identity (46265883384), 177/177 integration (46265883376), six workflows and actual Chromium transport cases 46265883432 and 46265883369; merged #45 (db60682) under owner authorization. No independent acceptance, global revocation, name-based trust, physical migration, root-loss recovery or production acceptance. Physical C2–C7 deferred; P1 gate open.

## Live authorization checkpoint — 2026-11-29
P1-09e.1 final reconciliation head ff18c587cb39c1b4c5515aabcdb5717524970903 passed 53/53 identity (46265883384), 177/177 integration (46265883376), six workflows and actual Chromium transport cases 46265883432 and 46265883369; merged #45 (db60682) under owner authorization. P1-09e.2 candidate: opt-in periodic device authorization monitor, initial deadline, fixed timer bounds, one periodic check in flight, close on denial/timeout, timer cleanup and no late reopening. Seven new unit cases and idle real-WebRTC/IndexedDB withdrawal case added. Exact-head CI pending. No per-frame enforcement, instantaneous or global revocation, durable name history, production acceptance or independent review. Browser throttling, suspension, uncancellable storage work and explicit API check concurrency remain limitations; physical C2–C7 deferred, P1 gate open.
