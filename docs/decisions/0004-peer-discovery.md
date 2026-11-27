# ADR-0004 — peer discovery and bootstrap (proposed)
Related: NET-002 (#8), GOV-001 (#3), ID-002 (#5), SEC-001 (#19). Status: conditional design only; P1-06 physical evidence and review remain outstanding. No technology selected for production.

## Problem
WebRTC does not discover arbitrary peers. A new peer needs a previously known reachable contact, out-of-band invitation, or rendezvous infrastructure. A DHT is useful only after joining a reachable overlay. STUN helps find candidates, TURN relays traffic; neither replaces authenticated application signaling. Browser lifecycle and NAT may prevent a phone from acting as a stable relay.

## Alternatives
| Candidate | Bootstrap | Trade-off |
|---|---|---|
| Manual signed invitation | Existing user shares fingerprint and initial signaling | Smallest trust surface; manual first contact; current lab baseline |
| Bounded neighbor exchange over authenticated channels | At least one live pinned peer | No dedicated directory; transitive discovery; not globally complete; vulnerable to eclipse and churn |
| libp2p DHT plus circuit relays | Reachable bootstrap and relay peers | Mature overlay abstractions; extra dependencies; browser routing/relay roles need measurement |
| Company rendezvous | Configured server | Convenient control comparison; violates target if mandatory |
| Community-operated rendezvous | Independent volunteer/native peers | Candidate fallback, requires availability and trust analysis |

## Proposed experiment
Start with an explicitly trusted invitation and a small bounded neighbor exchange. A knows B; B knows C; B can introduce a consenting C to A. A receives a self-signed short-lived contact record and may request an introduction. Signed offer/answer can transit B without granting B authority to alter endpoint identity or session; the new edge is established directly when ICE succeeds. B sees signaling metadata unless protected separately. A must explicitly trust the expected C fingerprint using an independent channel or a documented trust policy; an introduction is not identity proof. First test an already connected three-peer harness, then sparse overlay with churn. Do not build a full mesh at scale. Evaluate libp2p against this baseline before importing dependencies.

## References reviewed 2026-11-27
- https://webrtc.org/getting-started/peer-connections — ICE candidate exchange and signaling.
- https://libp2p.io/docs/browser-connectivity/ — browser transports and circuit relay constraints.
- https://libp2p.io/docs/webrtc-browser-connectivity/ — browser discovery, bootstrap, relay and DHT example.
- https://libp2p.io/docs/circuit-relay/ — relay semantics.
No third-party runtime dependency added; no performance or availability claim.
