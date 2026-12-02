# P3-R10 — bounded software WebGPU synthetic inference (#87)

Proposed research stacked on #86 exact head 808397510eb453da59ea59159451ff45d6cf44d9. AI-001, CMP-001, SEC-002, EVAL-001; refs #15/#13/#20/#21/#85/#83/#81 and ADR-0002. No product integration or gate closure.

## Experiment
Explicit local opt-in SYNAPSE_GPU_LAB=1, or local lab page Run button. Loopback-only allowlisted static server. Chrome/Chromium software fallback request must report adapter.info.isFallbackAdapter true. No fallback to mock or CPU reference as a substitute for GPU API output. Fixed R08 synthetic file, preflight and pinned upstream parser, actual DenseEngine forwardToken on [1,4,2], context 8, two layers, naive path, no speculative encode-ahead. R07 controlled device and R06 ledger bound logical allocations, operations, submissions, writes. Six submissions maximum, no arbitrary prompts or peer inputs. Compare 96 actual logits against independent CPU reference. Reject GPU validation errors, abort, device loss, mismatch or missing fallback adapter. Return raw logits and adapter identification, logical accounting and cleanup evidence. Process deadline and explicit close, no claim of instant GPU cancellation or physical memory release.

## Run
SYNAPSE_GPU_LAB=1 node research/p3-r10/run-browser.mjs

Browser flags enable SwiftShader/unsafe WebGPU and no sandbox only in isolated disposable lab runner, not recommended for general browser use. No remote site navigation or downloads. Software GPU backend executes WGSL through WebGPU, not proof of physical GPU acceleration or production inference. Local environment has Chromium 144 and SwiftShader libraries but no exposed /dev/dri device. Actual run pending; CI must fail on unavailable adapter or numerical mismatch. Parent #86 CI not yet observed at branch creation; CPU oracle values independently recomputed locally with Python 3.13.5 and NumPy 2.3.5. The browser workflow also runs the R09 CPU tests.

Next: record browser result and max absolute error, fix any incompatibilities, then test consented physical hardware and real pinned model artifacts. Independent review and owner-authorized merge required.
