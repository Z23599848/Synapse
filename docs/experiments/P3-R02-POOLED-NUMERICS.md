# P3-R02 — numerical inference primitives (#71)

Status: proposed offline research; local exact-blob tests passed; independent review and CI pending. Requirements AI-001, SEC-002, EVAL-001, LEGAL-001; parent #15, related #20/#21/#23 and ADR-0002. Base 3c72ca10f60164078fc0f4deaa624ce4fbff8b01; independent of #70 and #68. No change to gates.

## Provenance
Upstream https://github.com/Nehanth/pooled/tree/45b5ee275a8754a37fce4a6ce174f31e4a216ef4 with MIT notice retained verbatim.
- engine/gguf.js (31d5b1181d2fc6c1b414fa9aacda3ffdd8ecfad7): exact binary16 scratch views and conversion functions only; no parser or fetch code. The local filename retains gguf.js to preserve quant.js imports.
- engine/quant.js (422502ac73c96c0b21b419371a31c87fb111b2d9): complete unmodified source, adapter uses Q4 only.
- engine/sampling.js (a16ac9e912414ba8e0e3885584bb0e9bb70db728): complete unmodified source.
- LICENSE (f11d06652c95bcd52bc912de12c6f8066673083e): complete unchanged notice.
No new package dependencies; no model weights, browser GPU or remote execution. This is not a licence decision for Synapse.

## Scope and contract
Adapter snapshots ordinary Float32Array inputs (no shared memory), rejects nonfinite values and caps at 65,536 elements; Q4 requires blocks of 32, finite nonzero representable binary16 scale, and valid finite output. Greedy selection uses first maximal index. Lab caps are provisional; no resource authorization or untrusted wire parser. Q4 rounding follows upstream (binary16 ties away from zero, not GPU ties-to-even). Synthetic error tolerance is for a specific test vector, not a general accuracy guarantee. No model or tokenizer chosen or downloaded; does not meet AI-001.

Run `node --test research/p3-r02/numerics.test.mjs`. Acceptance: five synthetic tests pass; exact source provenance, bounded shapes, deterministic results, scale underflow/overflow rejection. Evidence: ../evaluation/runs/P3-R02-20261202-local.md (5/5 passed on exact code commit c5f3b5a93c4ef564a98ae8f9124e4b803077869e). Next: pin a small model revision, configuration, tokenizer and weight hashes; obtain legal review and independent reference logits; then evaluate DenseEngine dependency closure and GPU reference. Live jobs require CMP-001/CMP-002 and roadmap prerequisites.
