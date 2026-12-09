# CMP-001 / SEC-002 consent-governed compute and fail-closed job guard over Paxos leases (#109)

Proposed candidate stacked on PR #94 (`engineering/paxos-peerlab-leases`) exact head `2ff259e9cf19a0470fea341d44330d45af0ac29a`. Refs #109, #13 (`CMP-001`), #20 (`SEC-002`), #14 (`CMP-002`). No production integration or gate closure.

## Scope
- `src/compute/governor.mjs` (`CMP-001`): `ConsentGovernor`. Explicit informed opt-in (exact versioned disclosure acknowledgement plus bounded budgets), `pause`/`resume`/`revoke` that abort in-flight work synchronously through `AbortSignal`, per-job deadline clamped to remaining rolling daily budget, concurrency and per-job byte budgets, and a foreground-only policy that preempts on `visibilitychange` to hidden. Fails closed: invalid opt-in leaves state `off`; revocation requires fresh consent.
- `src/compute/job-guard.mjs` (`SEC-002`): `JobGuard`. Jobs are data-only envelopes with exact fields; kernel and model hash must be on a fixed allowlist, so a frame can never carry code, URLs or extra fields. Bounded frame size (checked before and after UTF-8 encoding), depth and key limits, `__proto__`/`constructor`/`prototype` rejection, strict base64 with per-kernel input caps, a global `AllocationLedger`, and a bounded per-peer `PeerRateLimiter` with strikes, temporary bans and fail-closed table-full behaviour. `inspect()` never throws.
- `src/compute/governed-worker.mjs`: `GovernedWorker` binds both to the existing `ComputeLeaseCoordinator`. Consent loss, background preemption, deadline expiry and executor failure are replicated as `LEASE_REVOKE` with an explicit reason; success replicates `LEASE_COMPLETE` with a SHA-256 `resultHash`. Lease proposals from one worker are serialised.
- `src/compute/reference-kernels.mjs`: two fixed reference kernels (`sum-u8`, `hold-until-abort`). No dynamic code loading.
- `lab/governed-compute/` + `tests/browser/governed-compute-smoke.mjs`: real 3-tab Chromium P-256 `PeerLab` mesh (`iceServers: []`) with real page visibility (`Page.bringToFront` flips `document.visibilityState` and fires `visibilitychange`).
- No file under `src/consensus/`, `src/identity/`, `src/transport/`, `src/dna/`, `src/cdn/` or `src/distribution/` was modified.

## Verification commands
```sh
python tools/validate_foundation.py
node --experimental-global-webcrypto --test tests/governed-compute.test.mjs tests/consensus.test.mjs tests/consensus-leases.test.mjs
node tests/browser/governed-compute-smoke.mjs
```

## Local results (Node `v22.15.1`, `Chrome/158.0.8127.37`)
- `python tools/validate_foundation.py`: `20` requirements, `22` work items, `4` negative checks passed.
- `tests/governed-compute.test.mjs` with `tests/consensus.test.mjs` and `tests/consensus-leases.test.mjs`: `29/29` passed, repeated `3` times with `0` failed. The `11` new tests cover opt-in validation, budgets, pause/revoke, foreground policy, `23` hostile-frame cases, rate limiting and bans, the allocation ledger, a `1500`-frame seeded fuzz, and three 3-peer authenticated `PeerLab` Multi-Paxos scenarios.
- `tests/browser/governed-compute-smoke.mjs`: passed twice (`committedSlots: 8`, `rateLimited: 16`, `preemptionReason: "background-preempt"`, `revokeReason: "consent-revoked"`, `postRevokeReason: "consent-revoked"`, `spoofRejectedTotal: 0`; hostile frames produced `0` consensus slots).

## CI results (pending run)

Limitations: CFT within a closed pinned membership only. Job frames are injected into the worker page by the test harness through CDP; only the Paxos lease traffic crosses the real `PeerLab` links. The kernel allowlist and the rate limiter protect a cooperating worker process but are not a sandbox against a compromised browser. Resource budgets bound wall-clock time, concurrency and bytes, not CPU/GPU utilisation or energy. No physical-device, privacy or owner review. Independent review and owner-authorized merge required.
