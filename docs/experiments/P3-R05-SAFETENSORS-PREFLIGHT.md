# P3-R05 — bounded Safetensors structural preflight (#77)

Proposed offline research, stacked on #76 at bed612ee149478e764b1eb24058b27597b6a9137. AI-001/SEC-002/EVAL-001; refs #15/#20/#21/#75/#73, ADR-0002. No engine execution or requirement/gate closure.

## Upstream inspection
Pinned Pooled engine/safetensors.js (blob 1a6a77395609b9f59cd8c2f4c0467f46aecab120) reads a header length and uses JSON.parse, then constructs tensor offsets without structural bounds validation. tensorF32 constructs typed-array views and BF16 expansion; fetchModelShard can fetch from the network. Keep exact vendored source unchanged; do not call these paths with unvalidated data. This increment does not invoke upstream code.

## Restricted contract
Ordinary fixed ArrayBuffer only, 300 MiB max file, 256 KiB max header, fatal UTF-8, restricted JSON parser with duplicate decoded keys, depth and node limits. Exactly expected local tensor inventory, BF16/F32 only, 1–4 positive dimensions <=65536, bounded elements, exact byte counts, aligned typed-array offsets, no overlap/gaps/trailing payload. Metadata string values only. Upper bound for equivalent F32 tensor bytes is 640 MiB; caller can tighten. This deliberately rejects some valid general Safetensors (e.g. empty/scalar tensors, other dtypes, arbitrary names). Not a general library or security proof. Expected inventory must be independently trusted and derived from a reviewed pinned model/config; not inferred from the same file. Returned metadata does not grant execution. No hash recheck or immutable data handoff in this function; caller must control buffer lifetime and preserve the verified artifact boundary. No numeric-value scan, GPU allocations, actual GPU memory bound, KV cache or allocator accounting; the conversion budget is logical tensor bytes only. No untrusted JS objects as callers. Model candidate still blocked, actual model inventory unverified.

## Verification
Run node --test research/p3-r05/preflight.test.mjs (Node 22.16.0). Nine synthetic tests, dedicated CI. No download, actual model or GPU. Dedicated CI passed 9/9 on code head e97bc16099687aef647110fb9b52dc1c4c75261b (PR merge ce0f6db, run 46921345490, job 143603356528). See ../evaluation/runs/P3-R05-20261202-ci.md. Independent review outstanding.

Parent #76 final head bed612ee149478e764b1eb24058b27597b6a9137: dedicated workflow 46920761204, job 143601216063, PR merge c6fdf32, actual logs 7 tests, 7 pass, 0 fail. Parent remains draft. No main-target workflow claim.

Next: derive exact model tensor inventory from independently verified config and architecture; separately implement GPU budget/lifecycle accounting and immutable or reverified handoff before calling DenseEngine. Independent review and owner-authorized merge required.
