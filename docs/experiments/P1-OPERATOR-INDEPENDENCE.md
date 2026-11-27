# P1-08 / GOV-001 (#3) — runtime independence experiment
Status: lab experiment added; verify actual workflow before claiming pass. Owner explicitly authorized deferral of physical tests, not acceptance of unverified requirements.
## Dependency inventory
| Component | Current lab | Runtime requirement / limitation |
|---|---|---|
| Application files | local HTTP loopback secure context | Required to load fresh client; not required for already loaded module execution; production needs trusted HTTPS/distribution |
| Initial contact | manually exchanged signed offer/answer and verified pins | At least one reachable trusted contact; empty cold start cannot discover overlay |
| Signaling after join | live authenticated neighbor | No company server in lab; needs consenting reachable intermediary |
| ICE | host-only | May fail across NAT; authorized STUN/TURN optional in UI; physical tests deferred |
| Relay | none in host-only test | Restrictive NAT may need community/operator service; no universal direct reachability claim |
| DNS/name resolution | none for loopback | Production origin DNS and signed name record resolution remain unsolved |
| Persistence | ephemeral identity and contact cache | Reload loses state; saved bootstrap and recovery not implemented |
| Model/artifact delivery and updates | no model or update runtime | Future signed distribution and availability must be evaluated |
| Test controller | local CDP automation | Test control and initial pins only; no SDP forwarding in D2, not deployed runtime |
## Scenarios
G1: load three tabs and all necessary modules, connect A-B/B-C, then close the static application HTTP listener and prove uncached fresh HTTP request fails. Existing ping must still work. With origin off, A queries B, receives C's consented contact, introduces over B and establishes direct A-C; close B and ping A-C again. This demonstrates same-host loaded-session independence from app origin, not internet independence.
G2: create a discovery instance with no live bootstrap in already loaded code; query must explicitly fail. Fresh HTTP load cannot reach stopped origin. This is not a saved returning-client test; reload persistence and independent artifact distribution are unimplemented.
G3 (future): persistent returning client with saved reachable bootstrap after service shutdown, cross-device origins and direct/relay WAN.
G4 (future): independent artifact/update distribution, provider shutdown and alternative bootstrap; model availability once model runtime exists.
No production service shutdown, public deployment or network outage claim. One physical host; synthetic data; origin only is stopped. Test harness remains online. Record actual results and failed runs; #3 stays open.
