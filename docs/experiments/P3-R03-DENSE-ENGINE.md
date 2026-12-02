# P3-R03 — staged DenseEngine and model reference (#73)

Status: proposed, quarantined source research. No engine execution or deployment. Base 3c72ca10f60164078fc0f4deaa624ce4fbff8b01. AI-001, SEC-002, EVAL-001, LEGAL-001; refs #15/#20/#21/#23, #69/#71, ADR-0002. Independent of drafts #70/#72/#68. No roadmap or canonical requirement change.

## Upstream source closure
Pooled revision 45b5ee275a8754a37fce4a6ce174f31e4a216ef4; MIT notice retained. Nine exact source files and LICENSE in research/p3-r03/vendor/pooled. Static relative imports from DenseEngine and tokenizer followed recursively (eight import edges); no package imports found by inventory scan. Source-lock lists upstream Git blob IDs, not a signed release or full security audit. No upstream code is invoked by the verification script. The full gguf.js is staged because DenseEngine imports it, although the initial reference uses safetensors. Duplicated earlier research primitives remain isolated and are not runtime dependencies.

DenseEngine provides layer ranges, WebGPU compute and KV-cache handling. safetensors.js contains HTTP fetch paths; these are not authorized for execution and must be excluded or replaced with verified local artifact loading. Parser size and allocation bounds, tokenizer compatibility, GPU limits/lifecycle, cancellation, numerical correctness, dependency security and licensing still require detailed review. No room transport or remote task execution imported.

## Proposed model
SmolLM2-135M-Instruct (HuggingFaceTB), revision 12fd25f77366fa6b3b4b768ec3050bf629380bac; publisher declares Apache-2.0. 30 layers, 576 hidden width, 9 attention heads, 3 KV heads, vocabulary 49152, BF16 safetensors ~269 MB. Pooled documents support for this family; actual compatibility unverified. Weight SHA-256 in model-candidate.json is publisher metadata, not locally reproduced. Configuration and tokenizer use the same immutable revision but SHA-256 values remain absent; model execution explicitly blocked. Raw Hugging Face hostname resolution failed in local environment. No weights downloaded or committed. Sources:
- https://huggingface.co/HuggingFaceTB/SmolLM2-135M-Instruct/commit/12fd25f77366fa6b3b4b768ec3050bf629380bac
- https://huggingface.co/HuggingFaceTB/SmolLM2-135M-Instruct/blob/12fd25f77366fa6b3b4b768ec3050bf629380bac/model.safetensors
- https://huggingface.co/HuggingFaceTB/SmolLM2-135M-Instruct/blob/12fd25f77366fa6b3b4b768ec3050bf629380bac/config.json
- https://huggingface.co/HuggingFaceTB/SmolLM2-135M-Instruct/blob/12fd25f77366fa6b3b4b768ec3050bf629380bac/tokenizer.json

## Verification
Run node research/p3-r03/verify-source.mjs and node --test research/p3-r03/verify-source.test.mjs. Exact source and licence, import inventory, altered/missing/extra/symlink rejection. These tests do not execute the vendored engine. Dedicated PR workflow is proposed for provenance verification only; no model download or third-party package install. Results pending.

Next: establish complete artifact hashes and independent reference logits on a consented test device; review loading/allocations and add restricted local adapter with GPU resource caps before first model execution. Compare against independent CPU reference with synthetic prompts; five repetitions per evaluation plan. No live peer jobs or gate closure.
