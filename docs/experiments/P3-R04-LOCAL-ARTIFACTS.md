# P3-R04 — bounded local model artifact verification (#75)

Status: proposed offline research, stacked on PR #74 at 5cdda3a7054ddbdc4258cb2bd9713b734afc813e. AI-001/CMP-001/SEC-002/EVAL-001/LEGAL-001; refs #15/#13/#20/#21/#23/#73, ADR-0002. No production imports, model execution, or gate change.

## Contract and trust boundary

The caller supplies an independently trusted complete SHA-256/exact byte-length pin set and explicit local Blob inputs for exactly model.safetensors, config.json and tokenizer.json. The pin status is a local assertion, not a cryptographic authority or proof of licensing. Do not use peer-provided pins, or infer trust from digest matches against a peer manifest. The caller must obtain pins through independently reviewed provenance. The current P3-R03 model candidate is rejected. Consent boolean is a trusted local caller assertion only; the function does not implement the full CMP-001 consent UI or resource policy.

Provisional lab limits: weights 300 MiB, config 64 KiB, tokenizer 16 MiB, aggregate 320 MiB maximum; caller can tighten the aggregate. Validate lengths before any read, snapshot pins and file references before awaits, hash all bytes with WebCrypto SHA-256, recheck abort before/after asynchronous operations, return only the complete verified byte bundle with executionAllowed=false. No fetch, model parser, GPU or code evaluation. No untrusted JavaScript caller threat boundary. Blob read and WebCrypto digest may allocate memory internally and cannot be preempted by AbortSignal; no claim of a process-memory bound, instant cancellation, thermal limits or endianness compatibility. Returned ArrayBuffers are mutable and must be controlled/reverified at the next trust boundary. No result returned on partial failure. No background compute.

## Model blocker

Publisher's pinned model page at https://huggingface.co/HuggingFaceTB/SmolLM2-135M-Instruct/blob/12fd25f77366fa6b3b4b768ec3050bf629380bac/model.safetensors confirms weight SHA-256 5af571cbf074e6d21a03528d2330792e532ca608f24ac70a143f6b369968ab8c and approximate 269 MB. Config page reports 861 bytes; tokenizer page reports approximately 2.1 MB. Displayed metadata is not exact downloaded bytes. Weight bytes, exact size and config/tokenizer SHA-256 remain unavailable and unverified; no new production pins, no model download. Existing candidate remains unchanged and blocked.

## Verification

Run node --test research/p3-r04/verify-artifacts.test.mjs with Node 22.16.0. Seven synthetic tests cover full bundle, candidate/incomplete/duplicate pins, missing/extra/non-Blob inputs, lengths and hashes, consent/budget, abort, and snapshots. CI workflow runs the dedicated suite, no model download. Dedicated CI passed 7/7 on code head 3251a3e2b14d3d5b45c299c7fe1fdc1cc366eb19 (PR merge test b548116, run 46920505060, job 143600294255); see ../evaluation/runs/P3-R04-20261202-ci.md. Independent review outstanding. Actual inference and browser device tests remain outstanding.

Next: review safetensors parsing and exact model tensor inventory against pinned config; obtain model bytes and complete independently reviewed pins; enforce GPU resource/lifecycle constraints; compare local inference to independent CPU reference. Independent review and owner-authorized merge required. This work does not close AI-001.
