# ADR-0003 — first browser connectivity experiment
Status: proposed; owner/independent review pending.
Related: ID-001 #4, NET-001 #6, NET-002 #8, GOV-001 #3, SEC-001 #19.

## Decision proposed
Use a dependency-minimal browser experiment: static local/HTTPS application, native Web Crypto and RTCPeerConnection with an ordered reliable data channel. Begin with out-of-band copy/paste of complete ICE-gathered offers/answers; no permanent application signaling server. In the first LAN trial use iceServers: []; explicitly report whether host-only candidates work. Separate WAN trials with documented STUN and, only if needed and explicitly configured, TURN. Verify peer identity and the exact signed signaling transcript using a trusted out-of-band fingerprint. DTLS encryption alone does not establish the application identity.

## Alternatives
- libp2p with discovery/signaling and relays: potentially useful later, but adds dependencies and browser reachability constraints before a baseline exists.
- Persistent centralized WebSocket signaling: convenient control case; violates the target if mandatory and company-operated.
- Native helper/peer: candidate if mobile browser lifecycle or connectivity is insufficient.

## Consequences
Manual signaling is not a scalable discovery mechanism, and HTTPS/application distribution may still use infrastructure. STUN/TURN introduce external dependencies; TURN relays payloads. A two-browser demonstration will not prove an internet-wide serverless network. No external relay is assumed available. This experiment excludes compute, social messaging, storage replication, public users and automatic discovery. No third-party runtime dependency selected.

## References
- Web Crypto: https://www.w3.org/TR/webcrypto-1/
- WebRTC peer connection: https://developer.mozilla.org/en-US/docs/Web/API/RTCPeerConnection
- Data channel limits/backpressure: https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Using_data_channels
- Signaling: https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Signaling_and_video_calling
