# P1-09e.2 — bounded live-session authorization (proposed)
ID-002 #5 / NET-001 #6 / SEC-001 #19. Prerequisite: #45 exact reconciliation-head verification and bounded merge. Not implemented or accepted.
## Problem
P1-09e.1 checks current authorization at explicit API boundaries. Idle channels and inbound frames can remain active after a locally observed withdrawal; a late post-check cannot undo delivered data. Persistent ledger checks require asynchronous cryptography and storage.
## Alternatives
1. Application-triggered recheck only: low overhead, no idle coverage (current).
2. Opt-in bounded periodic recheck: close the entire peer on denial, storage error, expiry or timeout. One check in flight; no unbounded queues or automatic reconnect. Does not guarantee instant revocation or per-frame authorization.
3. Per-frame async checks: stronger local admission but introduces queueing, latency, ordering, backpressure and potential denial-of-service. Requires separate design and benchmark before integration.
## Proposed first increment
Evaluate option 2 with conservative interval and deadline, explicit opt-in, fixed ceilings, one in-flight check, close and timer cleanup on any denial or timeout, no late result reopening a peer. Start monitoring only after explicit authorized factory creation, stop on close; test consent loss and observed withdrawal with no outbound API call. A timer can be throttled/suspended by browser lifecycle; state guarantee is only for an executing browser with bounded storage latency, not physical real-time revocation. No automatic renewal or remote-driven policy. Retain operation checks and original signed signaling.
## Acceptance proposal
Synthetic timing tests for initial authorization, invalid interval/deadline, close during outstanding check, no overlapping checks, timeout, late success ignored, no repeated callbacks after close. Real Chromium with an idle established link, strict IndexedDB and root-signed observed withdrawal, then verify both local transport closure and remote channel termination without explicit ping/recheck. Record observed closure latency, host count and foreground/background conditions. Benchmark recheck CPU/storage overhead before setting product defaults. Distinguish per-frame enforcement and global propagation as future work.
