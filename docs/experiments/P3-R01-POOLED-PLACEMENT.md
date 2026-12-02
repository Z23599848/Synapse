# P3-R01 — pinned Pooled placement research (#69)

Status: proposed isolated source-reuse experiment; not accepted or merged. Requirements AI-002, CMP-002, SEC-002, EVAL-001, LEGAL-001; parent #16, related #14/#20/#21/#23, ADR-0002. Base 3c72ca10f60164078fc0f4deaa624ce4fbff8b01. Does not close P1/P2/P3 or supersede #55/#65/#68. No changes to product modules, package dependencies or workflows.

## Provenance and scope
- Upstream: https://github.com/Nehanth/pooled/tree/45b5ee275a8754a37fce4a6ce174f31e4a216ef4
- Source: https://github.com/Nehanth/pooled/blob/45b5ee275a8754a37fce4a6ce174f31e4a216ef4/room/plan.js (blob c17557b559185f7555600d76d9dfb9cde039805b); exact initial section through splitWithin, before layer-cost section, no functional modifications.
- Licence: https://github.com/Nehanth/pooled/blob/45b5ee275a8754a37fce4a6ce174f31e4a216ef4/LICENSE (blob f11d06652c95bcd52bc912de12c6f8066673083e); full MIT notice preserved next to source.
- Only import-free arithmetic placement functions are vendored; no Pooled transport, remote module loading, GPU kernels, or model weights. No external dependency installation. This is not a licence decision for Synapse or other Pooled components.

## Contract
The Synapse wrapper accepts a bounded positive integer layer count (1–4096), 1–64 local admitted peer slots, integer relative byte weights and explicitly computed whole-layer limits (0–4096). Host is slot zero, must have at least one layer. A positive layer cap requires positive weight. Limits must be established independently after all model/runtime overhead, assuming uniform per-layer cost. Insufficient capacity returns a status with no assignments; invalid input or unexpected upstream invariants throws. No fallback that exceeds a cap. These bounds are proposed lab constants, not production thresholds. Planner grants no consent or authorization and does not allocate memory or execute a job.

## Verification
Run `node --test research/p3-r01/placement.test.mjs`. Tests: proportional placement, overflow redistribution, host and shortage policy, malformed/bounded input, deterministic 2,720 synthetic small-capacity cases. No model or device benchmark. Local verification passed on exact code blobs from commit d25e8252747189f475476276a112487831d3f44d; all six existing CI workflows passed on that commit. See ../evaluation/runs/P3-R01-20261202-local.md. Independent review and final-head CI remain pending. The existing workflows do not include the dedicated planner suite. Compare independent planner and latency-aware scheduling only after the reference model, consent/resource controls and workload contracts are established.

## Next
Under #15, pin a small open model and tokenizer, inspect licence and Pooled/LLMlet engine source and dependencies, and establish local correctness reference. Live inference remains gated on CMP-001/CMP-002 and roadmap prerequisites. No changes to canonical requirements or gate status.