# P3-R08 — synthetic DenseEngine initialization (#83)

Proposed offline integration, stacked on #82 exact head 81e438dec6690ce48d93c5c866ab15773c828bdd. AI-001, CMP-001, SEC-002, EVAL-001; refs #15/#13/#20/#21/#81, ADR-0002. No production change or gate closure.

## Scope
Fixed 2-layer tiny Llama-shaped FP32 synthetic fixture (hidden width 8, 2 attention heads, 1 KV head, intermediate 16, vocabulary 32, context 8). Twenty tensors, 5,792 payload bytes. Generate locally; R05 preflight checks the exact fixture inventory, then pinned Pooled parseSafetensors and DenseEngine.create run through R07 controlled interface and R06 ledger. No real model pins or file download; R04 artifact verification is intentionally not invoked for an in-process deterministic fixture. Fixture inventory and generator are coupled; no independent real-model correctness evidence.

Tests supply a mock WebGPU device: buffers store bytes in ArrayBuffers, pipeline creation and bind-group calls record descriptors, shader compilation reports synthetic success, all queue submissions/writes and encoder creation throw. This runs actual upstream JS initialization, not actual shader compilation, real WebGPU validation, numerical inference or logits. Mock-only lab contract; initializer returns statistics and closes session in finally, never returns engine or GPU handles. No arbitrary caller-supplied model, remote jobs or code execution authorization.

## Verification
Run node --test research/p3-r08/initialize.test.mjs; dedicated workflow also runs R06 and R07 suites. Six new synthetic tests: fixture determinism, real upstream initialization through mock facade, denial without consent, allocation-budget cleanup, async compile failure, revocation during compile. CI pending at creation. Parent R07 verification must be reconciled before acceptance; R06 10/10 verified in run 46923100401. No actual GPU or model validation.

Next: run the fixed tiny fixture on a consented WebGPU adapter with a separate independent CPU reference and numerical tolerances; verify actual shaders, binding/dispatch limits and cleanup. Real model remains blocked on complete artifact pins and independently reviewed inventory. Independent review and owner-authorized merge required.
