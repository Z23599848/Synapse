# NET-002 — discovery protocol design v0
Status: proposal; no implementation or verified discovery result. Read ADR-0004 and existing signed signaling contract. Synthetic lab contacts only. This is not a public directory or production naming scheme.

## Records and boundaries
Candidate contact record includes version, public-key fingerprint, SPKI, monotonic sequence, issued/expires timestamps, bounded capability flags, consent to introduction, and signature over deterministic domain-separated encoding. Never include a real username, location, raw SDP, IP address or social profile in general gossip. Transport reachability is negotiated separately. Bind records to fingerprint; reject invalid signature, wrong version, expired records, conflicting equal sequence, stale sequence and unknown fields. Sequence persistence across restart and revocation are ID-002 design dependencies; ephemeral records alone cannot solve durable replay.

## Messages
- NEIGHBOR_QUERY: authenticated requester, random request ID, bounded result limit.
- NEIGHBOR_RESPONSE: request ID, up to 16 eligible consented signed records, no recursive flooding.
- INTRO_REQUEST / INTRO_RESPONSE: source and target IDs, request ID, deadline, endpoint consent, explicit status.
- SIGNAL_FORWARD: authenticated route with signed endpoint offer/answer, request/session binding, recipient and expiry; intermediary may reject but must not rewrite signed fields. Apply existing verifySignal before setRemoteDescription. No forwarding of arbitrary commands.
Initial caps (proposed, not measured): 32 cached contacts, 16 records/response, 4 live introductions/peer, 60s contact TTL, 1-hop introductions initially. Bound all frames, bytes, timers, retries and rate; the existing 4 KiB application frame limit cannot carry arbitrary SDP. Define a reviewed bounded signaling message channel or fragmentation contract before implementation. Do not bypass current parser or quietly enlarge limits.

## State and trust
uninitialized -> invited -> connected -> discovery-ready -> candidate found -> introduction pending -> authenticated direct connection or explicit failure. New peer does not silently trust a gossip record or automatically dial unknown targets; introduction/identity policy must be explicit. Withdrawals and expiry stop advertising. Failed direct connectivity must report failure, not silently add a company relay. No peer enumeration or automatic discovery of strangers beyond consented lab peers. Cold start with no known reachable contact is explicitly unavailable.

## Acceptance tests
D1: A-B and B-C connected, no A-C edge; A receives C contact through B with consent.
D2: A-C introduced via B, pinned identity verified, direct ICE connection established when feasible; no manual SDP copy after bootstrap.
D3: invalid signature, stale/expired record, unknown field and duplicate/over-limit request rejected.
D4: B disconnects before introduction; explicit failure; after A-C connected, surviving link still works.
D5: empty bootstrap fails explicitly; returning peer with reachable saved contact may join.
D6: compare bounded neighbor exchange and libp2p on the same small topology; record actual dependencies and costs. Test WAN separately.
D7: opt-out removes record from local advertisement, expiry enforced; no claim of deleting all cached copies instantly.
No test is run by this design. Implementation starts only after relevant transport review, physical blocker disposition and protocol review.
