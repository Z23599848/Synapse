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

Pending the first exact-head GitHub Actions run. Record the implementation commit, PR merge ref, workflow run, cases, byte measurements, and environment after execution. Preserve failures and superseded runs as history.
