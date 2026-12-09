# P2-02 authenticated profile exchange research

**Status:** isolated protocol experiment. The P2 protocol remains proposed; this does not implement product profile exchange or close the P1 gate.

This experiment follows the P2-02 proposal in [PR #55](https://github.com/Z23599848/Synapse/pull/55) and the broad P2 scope in [issue #101](https://github.com/Z23599848/Synapse/issues/101). It uses two separate browser contexts, distinct generated root identities, signed P1 offer/answer signaling, an authenticated P1 WebRTC LabChannel, and real IndexedDB through the research-only P2-01b candidate.

The existing DiscoveryNode parser does not accept a profile message. The experiment therefore binds a research-only adapter directly to the authenticated LabChannel and uses the proposed v0 PROFILE_ADVERTISE envelope. It does not claim DiscoveryNode integration, a negotiated production extension, or interoperability.

## Candidate behavior exercised

- Separate admission, send, receive, and local storage consent callbacks; defaults deny peer admission and profile send/receive.
- Bind the sender's signed profile root to authenticatedPeerBinding for the current WebRTC link. The profile alias is never used as an identity or authorization input.
- Check the signed P2 profile wire against the shared network pin, the authenticated remote root, canonical encoding, and profile bounds.
- Send only a PROFILE_ADVERTISE envelope with the canonical profile wire in its record field. The sender reports queued; there is no delivery acknowledgment.
- Recheck receive authorization during profile observation and immediately before the IndexedDB row put inside the read/write transaction.
- Persist only after verification. Duplicate request IDs, unauthorized receive, invalid signer pin, stale sequence, and transaction-time consent loss leave the prior scope state intact.
- Reopen IndexedDB and verify the latest signed profile and withdrawal state.
- Measure the actual serialized profile and v0 discovery bytes, plus the equivalent P1 LabChannel transport frame bytes. Enforce the existing 1,024-byte profile, 3,000-byte discovery and 4,096-byte transport limits.

The per-observation authorization callback and transaction hook are research extensions to research/p2-01b/profile-store.mjs. They separate a local storage-consent decision from the peer-specific receive policy for this experiment.

## Running the experiment

With Node 22.16.0+ and Chrome or Chromium, set SYNAPSE_P2_PROFILE_EXCHANGE_LAB=1 and run node research/p2-02/run-browser.mjs.

In PowerShell, set $env:SYNAPSE_P2_PROFILE_EXCHANGE_LAB = '1', then run node research/p2-02/run-browser.mjs.

The dedicated workflow is .github/workflows/p2-02-profile-exchange.yml. It runs for P2-02 experiment or P2-01b candidate changes when a PR targets the P2-01b branch.

The experiment covers default-deny publication, valid signed exchange, fresh-request idempotence, duplicate-request rejection, wrong signing-root rejection, receive-consent denial, receive revocation at the database write boundary, stale sequence rejection, strict IndexedDB reopen, and signed withdrawal.

## Limits

The adapter bypasses DiscoveryNode parsing and lifetime accounting because the production parser does not yet accept this proposal. Policy values are synchronous lab callbacks; there is no UI consent design, profile request/response protocol, negotiation, forwarding, retry, or acknowledgment. The WebRTC signaling mailbox is a test-only loopback fixture. Two tabs on one host do not establish heterogeneous device behavior or power-loss durability. The P1 transport's existing auth and frame limits remain exercised, but this is not P2 acceptance or a security review.

No runtime files, dependency versions, or public profile policies are changed by this experiment. Production integration remains blocked on P1 gate disposition, the P2 contract and extension negotiation review, independent security review, and broader browser and device evidence.

## Run evidence

The latest exact-code-head browser run passed:

- Implementation commit: `52ebe24f3f68709c85b755ebb8f316d699c6282c`.
- PR merge ref used by that run: `60a55176b046b58e38564105f9841fd0ece6f418`.
- [GitHub Actions run #48221446337](https://github.com/Z23599848/Synapse/actions/runs/48221446337) passed on Ubuntu 26.04 with Node 22.16.0 and Chrome 158.0.8127.88.
- Two browser contexts on one host, two independently generated identities, authenticated P1 WebRTC LabChannel, and strict IndexedDB.
- All ten cases listed above passed. The run recorded a 991-byte profile, a 1,624-byte discovery envelope, and a 2,851-byte transport frame against limits of 1,024, 3,000, and 4,096 bytes respectively. The final row was sequence 3 with kind `withdrawn`.

Superseded failures are retained for traceability:

- Run [#48220470019](https://github.com/Z23599848/Synapse/actions/runs/48220470019), implementation commit `96c1846baee044c6b5e7531781325c7cbe06ca65`, failed at the wrong-root assertion. The adapter rejected the profile before send with `invalid-profile-fields`; the harness had expected the verifier's later `profile-root-pin-mismatch` label. The assertion was corrected to the actual fail-closed result.
- Run [#48220627685](https://github.com/Z23599848/Synapse/actions/runs/48220627685), implementation commit `00419699fcd94e6760b6d25206a8c8cf0b1710a8`, reached the second-profile case and rejected its fixture as `invalid-active-profile`. The alias exceeded the 24-character schema limit; it was shortened to `persisted-reconnect`.

The passing run validates this research harness only. It does not establish DiscoveryNode integration, P2 acceptance, production readiness, or closure of the P1 gate.
