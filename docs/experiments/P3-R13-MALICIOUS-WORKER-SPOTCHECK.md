# P3-R13 — Selective redundant spot-checking and Paxos worker quarantine against malicious activation poisoning (#97)

Proposed research stacked on `integration/p3-r12-paxos-leased-inference` (`d9d9dbbf49fd0f755af7bfd0e8c9c1f8038d721c`, PR #96). Addresses AI-004, SEC-001, SEC-002, CMP-001, CMP-002, EVAL-001; refs #16/#18/#13/#14/#20/#21/#89/#91/#93/#95, ADR-0002, ADR-0007. No product integration or gate closure.

## Threat Model & Design
- **Byzantine Activation Poisoning**: A compromised or faulty primary worker holding an active `layer-1` Multi-Paxos compute lease returns corrupted hidden-state vectors (including bounded finite bias like `+0.25` on `h1[0]` at `pos=1`, or non-finite `NaN`/`Infinity` values) while avoiding crash/disconnect triggers.
- **Selective Redundant Spot-Checking (`research/p3-r13/spot-check.mjs`)**: Host assigns an audit prefix lease (`shardId: 'layer-1:audit'`, `pos=0..spotCheckPos`) to an independent verifier worker and compares returned hidden-state activations element-wise via `compareHiddenVectors(primary, verifier, {absTol: 1e-4, relTol: 1e-4})` (`|p - v| <= absTol + relTol * max(|p|, |v|)`).
- **Replicated Multi-Paxos Quarantine (`research/p3-r13/quarantine.mjs`)**: On mismatch, Host commits a compact canonical `WORKER_QUARANTINE` command (with `sha256EvidenceHex` commitment over both workers' activation hashes and `mismatchedIndices`) through `MultiPaxosNode`. `applyQuarantinedLeaseLog` deterministically revokes active leases held by `workerId`, causes subsequent `LEASE_ACQUIRE`/`LEASE_RENEW`/`LEASE_COMPLETE` requests for `workerId` to fail closed with `{applied: false, reason: 'worker-quarantined'}`, and enables honest failover takeover by the verifier at `leaseEpoch = 2`.

## Experiment (`research/p3-r13/experiment.mjs`, `peer.mjs`, `run-browser.mjs`)
Three headless Chromium tabs connected via a full 3-way ECDSA P-256 authenticated `PeerLab` WebRTC mesh (`iceServers: []`):
1. **`honestSpotCheckPass`**: Host + Primary Worker B + Verifier C run tokens `[1, 4, 2]` with `spotCheckPos = 1`. Both workers agree at `pos=1` (`maxAbsDiff: 0`, `mismatchedIndices: []`), zero quarantines occur, Host completes at `epoch = 1` with `96/96` logits matching `P3-R09` CPU reference, all GPU buffer ledgers close with `activeCount: 0`, and all 3 tabs match bit-for-bit on replicated state.
2. **`maliciousPoisonDetectedAndQuarantined`**: Primary Worker B injects `+0.25` bias on `h1[0]` at `pos=1`. Verifier C detects divergence (`mismatchedIndices: [0]`, `maxAbsDiff ≈ 0.25`), Host commits `WORKER_QUARANTINE` over Multi-Paxos, confirms re-acquire for Primary Worker B fails closed (`worker-quarantined`), fails over `layer-1` to Verifier C at `leaseEpoch = 2`, replays `[1, 4, 2]`, and matches `96/96` logits against `P3-R09` CPU reference with identical `resultHash` and `activeCount: 0` across all WebGPU sessions.

## Run
```sh
python tools/validate_foundation.py
node --experimental-global-webcrypto --test research/p3-r13/spot-check.test.mjs research/p3-r12/leased-shard.test.mjs tests/consensus.test.mjs tests/consensus-leases.test.mjs research/p3-r09/cpu-reference.test.mjs research/p3-r11/shard-protocol.test.mjs
SYNAPSE_GPU_LAB=1 node research/p3-r13/run-browser.mjs
```

## Verification
- CI (`ubuntu-26.04`, Node `22.16.0`, `Chrome/158.0.8127.88`, adapter `google`/`swiftshader`, PR #98 merge ref `4567efc` of `ed386e4`): `P3 malicious worker spot-check` passed in `56s` (run `48210268838`, job `147984385905`: `validate_foundation.py` passed, `35/35` unit tests across R09/R11/R12/R13/consensus/leases, and 3-tab WebGPU + `PeerLab` passed `honestSpotCheckPass` [`epochUsed: 1`, `spotCheck.ok: true`, `maxAbsDiff: 0`, `host: 13039.1ms`, `96/96` logits `maxAbsoluteError: 8.446022867203418e-8`, `resultHash: 73e57727b70f054a017337750d9c4de4d8cbea78e6be500c7cd12b61fd4a63f3`] and `maliciousPoisonDetectedAndQuarantined` [`epochUsed: 2`, `spotCheck.ok: false`, `mismatchedIndices: [0]`, `maxAbsDiff: 0.2499999962747097`, `quarantineSlot: 3`, `reAcquireAttempt: {applied: false, reason: 'worker-quarantined'}`, `failoverLeaseReason: 'reassigned'`, `host: 18580.4ms`, `96/96` logits `maxAbsoluteError: 8.446022867203418e-8`, `resultHash: 73e57727b70f054a017337750d9c4de4d8cbea78e6be500c7cd12b61fd4a63f3`], `activeBuffers` all `0`, and bit-for-bit `snapshot()` agreement across all 3 tabs).
- Local Windows (Node `22.15.1`, `Chrome/158.0.8127.37`, `intel`/`gen-12lp`): `validate_foundation.py` (`20` requirements, `22` work items, `4` negative checks), `35/35` unit tests, and `run-browser.mjs` passed both scenarios (`96/96` logits `maxAbsoluteError: 4.724823098045672e-8`, `resultHash: 1f3f436136a01733a4e353df12cd07326710a840d9b8ddd4dbfdb2eb5f3b3e12`, `quarantinedCount: 0` / `1`, `reAcquireAttempt: {applied: false, reason: 'worker-quarantined'}`, `activeBuffers` all `0`, bit-for-bit `snapshot()` agreement).
- See [P3-R13 verification run](../evaluation/runs/P3-R13-20261209-ci.md) for run, job, and blob metadata.

## Limitations
- Assumes Host and the selected audit Verifier are non-colluding (if both collude, a mismatch goes unreported; collusion-resistant quorum requires `2f+1` redundancy).
- Deterministic 2-layer synthetic fixture (`hidden_size: 8`) on local single-host WebRTC (`iceServers: []`) with CFT Multi-Paxos across closed 3-peer membership (`validateQuarantineCommand` enforces trusted-quorum schema bounds rather than threshold BFT signatures). No trained weights, remote jobs, or gate closure.
