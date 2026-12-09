# P3-R14 — Capability-aware adaptive Paxos scheduling and controlled local vs layer-sharded WebGPU benchmark (#99)

Proposed research stacked on `integration/p3-r13-malicious-worker-spotcheck` (`e8b0f150e5f77cb14164a40f88ee7be38e409247`, PR #98). Addresses CMP-001, CMP-002, AI-003, EVAL-001; refs #13/#14/#17/#21/#89/#91/#93/#95/#97, ADR-0002, ADR-0007. No product integration or gate closure.

## Design
- **Consent-Gated Capabilities & Dynamic Pause Controls (`research/p3-r14/capabilities.mjs`)**:
  - `CAPABILITY_ADVERTISE`: replicates measured WebGPU warm token latency, PeerLab WebRTC RTT, GPU byte capacity, `maxSeq`, adapter metadata, and foreground state (`idle`, `background`, `foreground-busy`) across the Multi-Paxos quorum, failing closed unless `consent === true`.
  - `WORKER_PAUSE`: lets a worker pause or resume participation (`paused: true/false`), atomically revoking active leases held by that worker on pause and rejecting future `LEASE_ACQUIRE`/`LEASE_RENEW`/`LEASE_COMPLETE` with `worker-paused`.
  - `foreground-busy` workers are similarly denied new `LEASE_ACQUIRE` leases (`worker-foreground-busy`), and quarantined workers are blocked from capability updates and leases (`worker-quarantined`).
- **Adaptive Placement & Overhead Gate (`research/p3-r14/scheduler.mjs`)**:
  - `selectPlacement` filters excluded peers with explicit reasons (`quarantined`, `paused`, `no-consent`, `foreground-busy`, `insufficient-gpu-bytes`, `insufficient-max-seq`), estimates `hostStageMs + worker.measuredTokenMs + 2 * worker.rttMs`, and enforces `AI-003` (scale only when memory constraints require sharding or measured sharded latency outperforms local monolithic execution).
  - `summarizeBenchmark` computes `EVAL-001` comparative metrics (`localTotalMs`, `localWarmTokenMs`, `shardedTotalMs`, `shardedWarmTokenMs`, `speedupRatio`, `warmSpeedupRatio`, `networkBytesTransferred`, `logitsPassedBoth`, `resultHashMatch`).

## Experiment (`research/p3-r14/experiment.mjs`, `peer.mjs`, `run-browser.mjs`)
Three headless Chromium tabs connected via a 3-way ECDSA P-256 authenticated `PeerLab` WebRTC mesh (`iceServers: []`):
1. Runs monolithic 2-layer `DenseEngine` local baseline on Host A (`[1, 4, 2]`, `96/96` logits match `P3-R09`).
2. Measures live `PeerLab` WebRTC `DataChannel` RTT (`rtt-probe`) and local `layer-1` warm WebGPU token latencies on Workers B (`foreground-busy`) and C (`idle`), replicating capabilities through Multi-Paxos.
3. **Constrained Host Placement**: Excludes `foreground-busy` Worker B, rejects direct acquire on Worker B (`worker-foreground-busy`), schedules Worker C (`reason: 'host-memory-constrained'`), executes sharded `[1, 4, 2]`, verifies `96/96` logits and identical `resultHash`.
4. **Pause Enforcement & AI-003 Overhead Gate**: Pauses Worker C (`WORKER_PAUSE`), confirms `worker-paused` blocks new leases and renders constrained placement infeasible, then resumes Worker C and evaluates unconstrained placement where sharding overhead exceeds local gain (`mode: 'local-only'`, `reason: 'overhead-exceeds-gain'`).

## Run
```sh
python tools/validate_foundation.py
node --experimental-global-webcrypto --test research/p3-r14/adaptive-scheduler.test.mjs research/p3-r13/spot-check.test.mjs research/p3-r12/leased-shard.test.mjs tests/consensus.test.mjs tests/consensus-leases.test.mjs research/p3-r09/cpu-reference.test.mjs research/p3-r11/shard-protocol.test.mjs
SYNAPSE_GPU_LAB=1 node research/p3-r14/run-browser.mjs
```

## Verification
- CI (`ubuntu-26.04`, Node `22.16.0`, `Chrome/158.0.8127.88`, adapter `google`/`swiftshader`, PR #100 merge ref `e3a0527` of `59c8bc2`): `P3 adaptive capability scheduling` passed in `45s` (run `48211979472`, job `147990231635`: `validate_foundation.py` passed, `39/39` unit tests across R09/R11/R12/R13/R14/consensus/leases, and 3-tab WebGPU passed `localBaseline` [`totalMs: 26.8`, `warmTokenMs: 3.7`, `96/96` logits `maxAbsoluteError: 8.446022867203418e-8`], `shardedExecution` [`totalMs: 9410.6`, `warmTokenMs: 12.1`, `hostStageMs: 7.65`, `networkBytesTransferred: 2152`, `resultHashMatch: true`], `constrainedPlacement: layer-sharded (host-memory-constrained)`, `busyAcquireAttempt: worker-foreground-busy`, `pausedAcquireAttempt: worker-paused`, `unconstrainedPlacement: local-only (overhead-exceeds-gain)` [`warmSpeedupRatio: 0.3058`], `activeBuffers` all `0`, bit-for-bit `snapshot()` agreement).
- Local Windows (Node `22.15.1`, `Chrome/158.0.8127.37`, `intel`/`gen-12lp`): `validate_foundation.py`, `39/39` unit tests, and `run-browser.mjs` passed (`localBaseline`: `totalMs: 47.7`, `warmTokenMs: 10.2`, `resultHash: 1f3f436136a01733a4e353df12cd07326710a840d9b8ddd4dbfdb2eb5f3b3e12`; `shardedExecution`: `totalMs: 201.2`, `warmTokenMs: 29.7`, `networkBytesTransferred: 2144`, `resultHashMatch: true`, `unconstrainedPlacement`: `mode: 'local-only'`, `reason: 'overhead-exceeds-gain'`, `activeCount: 0` across all WebGPU sessions, bit-for-bit `snapshot()` agreement).
- See [P3-R14 verification run](../evaluation/runs/P3-R14-20261209-ci.md) for run, job, and blob metadata.

## Limitations
- Deterministic 2-layer synthetic fixture (`hidden_size: 8`) on local single-host WebRTC (`iceServers: []`): small hidden size means sharding transport/orchestration overhead outweighs parallelism on an unconstrained host (explicitly captured by `overhead-exceeds-gain`). Larger production models on heterogeneous multi-host WAN links require separate measurement once pinned model weights are enabled.
- Assumes CFT Multi-Paxos across closed 3-peer membership; no product integration, model downloads, or gate closure.
