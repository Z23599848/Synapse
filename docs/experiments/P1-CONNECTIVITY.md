# P1 experiment E-NET-001 — authenticated two-browser connectivity
Status: design only. Work IDs: ID-001, NET-001; later NET-002 and GOV-001. Synthetic messages only. No real personal data, production deployment or AI execution.

## Objective
Determine whether two heterogeneous browsers can establish an authenticated data channel without a mandatory company-operated signaling service. Separate host-only LAN, STUN-assisted WAN and relay-assisted WAN cases. An unsuccessful direct WAN connection is useful evidence, not a reason to silently add a central service.

## Design
1. Each browser generates an ECDSA P-256 key pair using Web Crypto in a secure context, private key non-extractable. Export the public key as SPKI DER. Peer ID = base64url(SHA-256(SPKI)). This is a prototype identity suite, not a final wire standard. Ephemeral in-memory keys initially; persistence, recovery and revocation are later work. Sign only domain-separated, explicitly specified fields.
2. Create RTCPeerConnection with explicitly selected ICE mode. Initiator creates one reliable ordered data channel; both wait for ICE gathering complete with a bounded timeout (proposed 30 s). Exchange signed JSON offer/answer envelopes out of band. Do not log full SDP, private keys or network addresses in repository artifacts.
3. For envelope v1 sign UTF-8 bytes of JSON.stringify of a fixed-order array of strings: ["synapse/p1/signal/v1", role, sessionId, senderPeerId, recipientPeerId, issuedAtUtc, expiresAtUtc, nonce, offerDigest, sdp]. For offer recipientPeerId must match pre-shared intended peer ID; offerDigest empty for offer, base64url SHA-256 of exact signed offer bytes for answer. UTC times ISO 8601 UTC with milliseconds. Session and nonce each 128-bit random base64url. Reject unknown role, malformed fields, unexpected IDs, invalid signature, expired/replayed nonce, wrong session/offer digest and oversized input before setRemoteDescription. Verify each peer's SPKI fingerprint using an independently trusted out-of-band channel; signatures without key pinning are not identity authentication. Do not rely on an untrusted signaling channel to supply expected fingerprints. Signature format Web Crypto ECDSA raw r||s (64 bytes). Design needs independent crypto review.
4. Open the data channel only for application traffic after both signaling records and expected peer IDs have been verified. Exchange fixed synthetic HELLO and PING/PONG frames bound to sessionId. Enforce sequence, size, state and nonce; reject unexpected frames. No arbitrary execution or private inputs.
5. Use explicit connect/close controls and a visible connection status. Abort on authentication failure, timeout, malformed frame, resource cap or disconnect. No automatic retries in this first experiment; record failed attempt and repeat manually.
6. Proposed initial caps (not measured targets): SDP envelope 64 KiB, application message 4 KiB UTF-8, queued data 64 KiB, 100 ping samples per connection, 30 s setup timeout, 5 s per ping. Respect negotiated maximum message size if lower; stop on backpressure. No background processing. No telemetry sent elsewhere.

## Experiment matrix
| Case | Devices/network | ICE configuration | Evidence |
|---|---|---|---|
| C1 | Two tabs, same host | host-only | smoke baseline; not two devices |
| C2 | Laptop + phone, same Wi-Fi | host-only | direct candidate pair type, success, RTT |
| C3 | Laptop + phone, distinct networks | host-only | success or explicit failure |
| C4 | Same as C3 | explicitly configured STUN | direct/reflexive success or failure; record provider |
| C5 | Restrictive NAT / distinct network | consented TURN if available | relay pair type, latency and dependency cost |
| C6 | C2–C5 | tampered/expired/replayed signaling or wrong peer | fail closed; no application frames |
| C7 | C2–C5 | close tab, disable network, oversized input | bounded failure and resource cleanup |

For each feasible positive case perform at least 5 independent attempts (proposed). Record device/browser versions, network class, configured infrastructure, actual ICE candidate pair type via getStats (if exposed), setup time, 100 RTT samples or reason unavailable, bytes, success/failure and limitations. Never equate a same-device test with WAN evidence. If TURN or a real device is unavailable, mark the relevant case blocked. Use redacted logs and synthetic payloads only. Test stale profile sequence separately under ID-001.

## Acceptance
- Authenticated channel between two real heterogeneous devices on LAN; 5/5 positive attempts as provisional lab target, failures retained.
- WAN behavior measured with direct/relay dependencies explicitly enumerated; no promise that direct WAN always works.
- All specified tamper, replay, wrong-peer and oversize cases rejected; no application traffic after failure.
- Reproducible setup and teardown, recorded measurements and evidence linked to #4/#6. Independent review before declaring the requirements verified.
- No production code in P0; implement only after gate approval.

## Evidence
Use [run template](../evaluation/RUN-TEMPLATE.md). This document is a plan; no measurements exist yet.