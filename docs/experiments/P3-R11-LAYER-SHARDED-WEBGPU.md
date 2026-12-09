# P3-R11 — bounded two-browser layer-sharded synthetic WebGPU inference (#89)

Proposed research stacked on PR #88 (`research/p3-r10-webgpu-synthetic`) exact head `d11702f6fecd7ef6746bc148ee1255b28d46c161`. AI-002, AI-004, CMP-001, SEC-002, EVAL-001; refs #16/#18/#13/#20/#21/#87 and ADR-0002. No product integration or gate closure.

## Experiment
- Explicit local opt-in `SYNAPSE_GPU_LAB=1` and per-peer consent flag. Loopback-only allowlisted HTTP server (`127.0.0.1`).
- Two separate headless Chrome tabs connected over real loopback `RTCPeerConnection` + `RTCDataChannel` (`iceServers: []`):
  - **Host peer** (`research/p3-r11/host.html`): holds `model.embed_tokens.weight`, `model.layers.0.*`, and `model.norm.weight` only (`layerRange: [0, 1]`, `hasEmbed: true`, `hasHead: true`). Runs `DenseEngine.embedRun`, sends bounded `hidden-in` activation frame (`synapse.p3.shard.v1`, <= 512 bytes), receives `hidden-out`, and runs `DenseEngine.headFromHidden`.
  - **Worker peer** (`research/p3-r11/worker.html`): holds `model.layers.1.*` only (`layerRange: [1, 2]`, `hasEmbed: false`, `hasHead: false`). Validates `hidden-in`, runs `DenseEngine.runHidden`, and returns `hidden-out`.
- Both peers require confirmed software fallback WebGPU (`adapter.info.isFallbackAdapter === true`) behind `createControlledDevice` logical buffer/operation/submission/write budgets.
- Scenarios executed by `research/p3-r11/run-browser.mjs`:
  1. `distributed-happy-path`: three synthetic tokens `[1, 4, 2]`; compares all 96 distributed logits against `P3-R09` CPU reference via `compareLogits` and checks `activeCount === 0` after close on both peers.
  2. `worker-loss-fail-closed`: worker emits `revoke` control frame and closes `RTCDataChannel` after token 0; host must fail closed without local fallback and release all GPU buffers (`activeCount === 0`).
  3. `malformed-activation-fail-closed`: worker sends non-finite activation element (`null`); host must reject fail-closed and release all GPU buffers (`activeCount === 0`).

## Run
```sh
node --test research/p3-r11/shard-protocol.test.mjs
SYNAPSE_GPU_LAB=1 node research/p3-r11/run-browser.mjs
```

Limitations: synthetic 2-layer model (`hidden_size: 8`), software fallback WebGPU (`google`/`swiftshader`), same-host two-tab loopback WebRTC only, no trained model weights, no WAN churn, no physical GPU acceleration, and no gate closure. Independent review and owner-authorized merge required.
