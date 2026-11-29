# P1-08 / GOV-001 (#3) — runtime independence experiment
Status: G1/G2 and subsequent R2–R8 bounded lab experiments passed; full GOV-001 remains open. Owner explicitly authorized deferral of physical tests, not acceptance of unverified requirements.
## Dependency inventory
| Component | Current lab | Runtime requirement / limitation |
|---|---|---|
| Application files | local HTTP loopback secure context | Required to load fresh client; not required for already loaded module execution; production needs trusted HTTPS/distribution |
| Initial contact | manual baseline; R6/R7 automatic mailbox signaling with preprovisioned capabilities and verified pins | At least one reachable trusted contact; empty cold start cannot discover overlay |
| Signaling after join | live authenticated neighbor | No company server in lab; needs consenting reachable intermediary |
| ICE | host-only | May fail across NAT; authorized STUN/TURN optional in UI; physical tests deferred |
| Relay | none in host-only test | Restrictive NAT may need community/operator service; no universal direct reachability claim |
| DNS/name resolution | none for loopback | Production origin DNS and signed name record resolution remain unsolved |
| Persistence | ephemeral identity/contact cache; G5 public DNA IndexedDB and R2 portable recovery | Durable user identity and live route acquisition remain unresolved |
| Model/artifact delivery and updates | R5 verified signed application release from alternate loopback origin; no model runtime | Independent hosting, key rotation, rollback and model distribution remain open |
| Test controller | local CDP automation | Test control and initial pins only; no SDP forwarding in D2, not deployed runtime |
## Scenarios
G1: load three tabs and all necessary modules, connect A-B/B-C, then close the static application HTTP listener and prove uncached fresh HTTP request fails. Existing ping must still work. With origin off, A queries B, receives C's consented contact, introduces over B and establishes direct A-C; close B and ping A-C again. This demonstrates same-host loaded-session independence from app origin, not internet independence.
G2: create a discovery instance with no live bootstrap in already loaded code; query must explicitly fail. Fresh HTTP load cannot reach stopped origin. This is not a saved returning-client test; G5/R2/R5 subsequently test bounded persistence and alternate delivery; full cold start remains unresolved.
Later G3–G5 and R2–R8 evidence is indexed in P1-EXECUTION-STATUS.md. R9 capability acquisition, asymmetric failover, independent physical hosting and direct/relay WAN remain open.
No production service shutdown, public deployment or network outage claim. One physical host; synthetic data; origin only is stopped. Test harness remains online. Record actual results and failed runs; #3 stays open.

## R4a dependency boundary regression
P1-08/R4a candidate: fresh isolated Chromium context with cache disabled and both known loopback application origins stopped; require both navigation failures and absent app controls, while previously authenticated loaded peers still ping and retrieve verified DNA. Root-loss policy documented as a proposed no-silent-recovery boundary; no runtime/key policy change. CI and actual R4a output pending. No autonomous cold start, independent physical provider or WAN evidence; a trusted available client artifact, independently verified pins and reachable rendezvous remain necessary. Root-loss continuity, physical C2–C7, independent review and legal review remain outstanding; P1 gate open. See P1-COLD-START-BOUNDARY.md. Earlier inventory rows are historical; updated inventory in R4a document distinguishes current local mechanisms from production dependencies.
