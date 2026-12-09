# P3-R10 — bounded software WebGPU synthetic inference (#87)

Proposed research stacked on #86 exact head 808397510eb453da59ea59159451ff45d6cf44d9. AI-001, CMP-001, SEC-002, EVAL-001; refs #15/#13/#20/#21/#85/#83/#81 and ADR-0002. No product integration or gate closure.

## Experiment
Explicit local opt-in SYNAPSE_GPU_LAB=1, or local lab page Run button. Loopback-only allowlisted static server. Chrome/Chromium software fallback request must report adapter.info.isFallbackAdapter true. No fallback to mock or CPU reference as a substitute for GPU API output. Fixed R08 synthetic file, preflight and pinned upstream parser, actual DenseEngine forwardToken on [1,4,2], context 8, two layers, naive path, no speculative encode-ahead. R07 controlled device and R06 ledger bound logical allocations, operations, submissions, writes. Six submissions maximum, no arbitrary prompts or peer inputs. Compare 96 actual logits against independent CPU reference. Reject GPU validation errors, abort, device loss, mismatch or missing fallback adapter. Return raw logits and adapter identification, logical accounting and cleanup evidence. Process deadline and explicit close, no claim of instant GPU cancellation or physical memory release.

## Run
SYNAPSE_GPU_LAB=1 node research/p3-r10/run-browser.mjs

Browser flags enable SwiftShader/unsafe WebGPU and no sandbox only in isolated disposable lab runner, not recommended for general browser use. No remote site navigation or downloads. Software GPU backend executes WGSL through WebGPU, not proof of physical GPU acceleration or production inference. Removing `--use-angle=swiftshader` and preferring `/usr/bin/google-chrome` on Linux (commit `ac33193`) resolved fallback adapter acquisition on Chrome 158. CPU oracle values were independently recomputed locally with Python 3.13.5 and NumPy 2.3.5.

## Verification
- CI run `48192166993` (job `147922529692`, `ubuntu-26.04`, Node `22.16.0`, `Chrome/158.0.8127.88`, PR merge test `ef639ac` of `ac33193`): `5/5` R09 CPU tests and `P3-R10` software WebGPU experiment passed (`google`/`swiftshader`, `isFallbackAdapter: true`, `96/96` logits compared, `maxAbsoluteError: 8.446022867203418e-8`, `operations: 244`, `submissions: 6`, `writeBytes: 24`, `activeCount: 49 -> 0`).
- Local Windows run (Node `22.15.1`, `Chrome/158.0.8127.37`): `33/33` R06–R09 unit tests and `P3-R10` browser experiment passed with identical `maxAbsoluteError: 8.446022867203418e-8` and `activeCount: 49 -> 0`.
- See [P3-R10 verification run](../evaluation/runs/P3-R10-20261209-ci.md) for full details and earlier diagnostic failures.

Next: `P3-R11` bounded two-browser layer-sharded synthetic WebGPU inference over WebRTC; real `SmolLM2-135M-Instruct` weights remain blocked pending owner-verified complete SHA-256 pins. Independent review and owner-authorized merge required.
