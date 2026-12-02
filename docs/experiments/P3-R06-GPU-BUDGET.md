# P3-R06 — GPU buffer planning and allocation ledger (#79)

Proposed isolated research stacked on #78 at 73f5486df4352be4ae9943c9245de1eaca4e40d0; CMP-001, AI-001, SEC-002, EVAL-001; refs #13/#15/#20/#21/#77 and ADR-0002. Main unchanged. No engine integration, device acquisition or model execution.

## Upstream inspection
Pinned DenseEngine blob 1fbf68dd9126958157bfad5be17a8779c5295445: _init lines 55–69, buffers 170–260, _buf 345–354, checkpoints 26–45, lazy logits 550, batched scratch 588–612 and dynamic headBatch 939–944. Weights, caches, work buffers, lazy allocations and checkpoint copies all need accounting. Some configurations temporarily duplicate QKV buffers. A static estimate alone cannot authorize execution.

## Restricted scope
denseLogicalMinimum computes logical FP32 weights, KV cache and minimum single-token scratch for a tied-embedding Llama-style dense model, without Q/K norm, biases or untied heads. No model-specific config accepted yet. It omits uniforms, padding, transient upload/conversion, batched/speculative buffers, pipeline state, driver overhead and other physical memory costs. Largest buffer estimate is a lower bound. No admission claim; executionAllowed=false.

createBufferLedger accepts trusted local device, explicit consent assertion, AbortSignal and a cumulative byte ceiling up to 1 GiB. It snapshots declared device limits, validates descriptors and whole-buffer binding limits before createBuffer, caps allocation count, charges attempted allocations permanently, tracks logical live bytes and releases tracked buffers on revoke/close or synchronous failure. No refund after destroy; actual reclaim timing is unknown. Destroy failure closes the ledger and records uncertainty. Handles are returned to trusted local code only; no adversarial JS boundary. WebGPU async validation errors, device.lost, submission completion, externally created buffers, textures, bind groups and real device limits require integration review. This ledger is not wired to DenseEngine and cannot control allocations that bypass it. Consent boolean is not a full CMP-001 UI or policy. No physical GPU claim.

## Verification
node --test research/p3-r06/gpu-budget.test.mjs, Node 22.16.0. Nine synthetic tests with mock devices, no WebGPU or model weights. Dedicated CI pending. Parent #78 code head e97bc16099687aef647110fb9b52dc1c4c75261b passed 9/9 in run 46921345490; documentation head 73f5486df4352be4ae9943c9245de1eaca4e40d0 has no observed workflow at time of this increment (path-filtered workflow). No final-head CI claim.

Next: complete independently verified model config and expected tensor inventory; prove engine allocations go through a controlled device adapter, handle asynchronous errors and device loss, enforce token/context and lifecycle policy, then run a small consented reference on physical GPU. No requirement/gate closure; independent review and owner-authorized merge required.
