# P3-R12 — Paxos-leased fault-tolerant layer-sharded WebGPU inference (#95)

Proposed research converging `engineering/paxos-peerlab-leases` (`2ff259e9cf19a0470fea341d44330d45af0ac29a`, PR #94) and `research/p3-r11-layer-sharded-webgpu` (`43b14d58d6212f5691b62b585d433455d8de9d08`, PR #90). AI-002, AI-004, CMP-001, CMP-002, SEC-002, EVAL-001; refs #16/#18/#13/#14/#20/#21/#89/#91/#93, ADR-0002, ADR-0007. No product integration or gate closure.

## Experiment
- Three headless Chromium tabs connected via a full 3-way ECDSA P-256 authenticated `PeerLab` WebRTC mesh (`iceServers: []`).
- `research/p3-r12/leased-shard.mjs`: `AuthenticatedShardMux` multiplexes `synapse.paxos.v1` and `synapse.p3.leased-shard.v1` over `LabChannel`, enforcing `decoded.from === authenticatedRemoteId` on every inbound frame. `assertAuthorizedWorkerLease` gates worker GPU allocation and every token forward on an active replicated Multi-Paxos lease.
- `research/p3-r12/experiment.mjs` + `run-browser.mjs`:
  1. Verifies unauthorized worker (`no committed lease`) refuses GPU execution (`lease-not-authorized`, zero GPU calls).
  2. Host acquires `leaseEpoch: 1` for Primary Worker B, completes token 0, Worker B crashes before token 1 and closes its `PeerLab` links (`activeCount: 0`).
  3. Host detects `worker-disconnected`, revokes epoch 1 on surviving 2/3 Multi-Paxos quorum, acquires `leaseEpoch: 2` for Backup Worker C, resets `DenseEngine`, replays tokens `[1, 4, 2]`, verifies `96/96` logits against `P3-R09` CPU reference, and commits `LEASE_COMPLETE` with SHA-256 `resultHash`.

## Run
```sh
python tools/validate_foundation.py
node --experimental-global-webcrypto --test research/p3-r12/leased-shard.test.mjs tests/consensus.test.mjs tests/consensus-leases.test.mjs research/p3-r09/cpu-reference.test.mjs research/p3-r11/shard-protocol.test.mjs
SYNAPSE_GPU_LAB=1 node research/p3-r12/run-browser.mjs
```

## Verification
- CI (`ubuntu-26.04`, Node `22.16.0`, `Chrome/158.0.8127.88`, PR #96 merge test `6414757` of `5a1d767`): all `10/10` PR workflows passed, including `P3 Paxos-leased WebGPU inference` (run `48208408088`, job `147978098142`: `validate_foundation.py` passed, `31/31` unit tests across R09/R11/R12/consensus/leases, and `3`-tab WebGPU + `PeerLab` failover passed with `recoveryElapsedMs: 4939`, `recoveredLatenciesMs: [4911.6, 9.9, 12.1]`, `96/96` logits `maxAbsoluteError: 8.446022867203418e-8`, `resultHash: 73e57727b70f054a017337750d9c4de4d8cbea78e6be500c7cd12b61fd4a63f3`, `activeCountAfterClose: 0` on all 3 tabs).
- Local Windows (Node `22.15.1`, `Chrome/158.0.8127.37`): `31/31` unit tests and `3`-tab browser failover passed (`recoveryElapsedMs: 11861.9`, `96/96` logits `maxAbsoluteError: 8.446022867203418e-8`).
- See [P3-R12 verification run](../evaluation/runs/P3-R12-20261209-ci.md) for all 10 run IDs.

## Lease-revocation fencing follow-up

Follow-up commit `9a91f27c9fb9893f88cef43a907a5a0b29f56841` closes an async time-of-check/time-of-use gap: worker shard computation and host embedding/head computation now recheck that the same owner and lease epoch remain active after each awaited operation completes. If a revoke is observed during computation, the result is discarded before it can be sent or included in the run. A regression test revokes the lease while worker computation is pending and verifies that no publish continuation runs.

- Local Windows focused verification: `32/32` tests passed across R12 leased-shard, consensus, consensus-leases, R09 CPU reference and R11 shard protocol; `python tools/validate_foundation.py` passed (`20` requirements, `22` work items, `4` negative checks); `node --check` passed for `experiment.mjs` and `leased-shard.mjs`.
- Local browser lab: a rerun timed out waiting for lease epoch 2. The same timeout reproduced at unchanged baseline `d9d9dbbf49fd0f755af7bfd0e8c9c1f8038d721c`; diagnostics showed only epoch 1 active and no observed revoke commit or epoch-2 activation. Exact-head CI for follow-up head `81bc61aa68f22e42ab10a094973bb670f4e6cf07` passed the 3-tab browser failover; see the run record for results. The local timeout remains recorded as an unresolved local-versus-CI discrepancy.

Limitations: synthetic 2-layer model (`hidden_size: 8`), software fallback WebGPU (`google`/`swiftshader`), single-host 3-tab WebRTC, CFT within closed pinned membership (not BFT), no trained weights, and no gate closure. Independent review and owner-authorized merge required.
