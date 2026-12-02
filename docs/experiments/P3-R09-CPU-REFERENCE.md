# P3-R09 — independent CPU numerical reference (#85)

Proposed research stacked on #84 exact head 393c6dfa924b33df0793b0e4b543ceac2026af29. AI-001, SEC-002, EVAL-001; refs #15/#20/#21/#83/#81, ADR-0002. No production changes or gate closure.

## Method
Independent scalar Float64 implementation for the fixed R08 synthetic file: RMSNorm, half-split RoPE, causal grouped-query attention with shared KV head, residuals, SwiGLU and tied embedding output. No Pooled arithmetic kernels are called. The scalar reference reads the deterministic fixture bytes; the independent NumPy oracle derives weight matrices from the fixture specification instead of parsing its bytes. This is an independent implementation of the intended math, not independent human review or proof of trained model correctness.

Local oracle actually executed in Python 3.13.5, NumPy 2.3.5 (already available, no install), Linux. Formula recorded as oracle.py; output golden.json contains all 96 rounded logits for tokens [1,4,2]. Fixture has repeating weights; later tests should add nonrepeating asymmetric tensors and multi-head variation. JS regression requires absolute difference below 1e-10 against oracle. Future GPU comparator uses absolute tolerance 1e-4 plus relative 1e-4; provisional, not calibrated on device. Exact dimensions and finite logits required. Comparator result does not authorize execution.

## Verification
Run node --test research/p3-r09/cpu-reference.test.mjs, Node 22.16.0. Five dedicated cases. Dedicated workflow includes R06–R09, 33 tests expected; pending. No GPU or shader invocation. Oracle run is actual local CPU evidence, not CI evidence.

Parent exact #84 head 393c6dfa924b33df0793b0e4b543ceac2026af29: run 46925369331, job 143618471742, merge test f0d13fb, actual logs 28/28 passed, zero failures. #82 head 81e438dec6690ce48d93c5c866ab15773c828bdd: run 46924427102, job 143615035658, merge test 33161cd, 22/22 passed. Both drafts. Distinct cumulative research tests before R09 = 59 (no double-counting repeated parent suites).

Next: explicit consented local browser WebGPU synthetic harness with time/token/dispatch limits and independent comparison against CPU reference, report adapter and actual raw logits. Actual model bytes and real model validation remain blocked. No real GPU or distributed inference demonstrated.
