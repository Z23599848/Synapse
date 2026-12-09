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

Limitations: synthetic 2-layer model (`hidden_size: 8`), software fallback WebGPU (`google`/`swiftshader`), single-host 3-tab WebRTC, CFT within closed pinned membership (not BFT), no trained weights, and no gate closure. Independent review and owner-authorized merge required.
