# Evaluation run: EVAL-001 / SEC-001 protocol boundary & diagnostic validator (2026-12-26)

- **Branch**: `engineering/eval-001-protocol-boundary-regression`
- **Base commit (`main`)**: `851376b73acc478903e254271c3fb775f9344ee8`
- **Requirements linked**: `EVAL-001`, `SEC-001` (exercises existing contracts from `NET-001`, `NET-002`, `ID-001`, `CMP-001`)
- **Environment**: Windows, PowerShell 5.1, Node.js `v22.15.1`, Python `3.13.6`
- **PR status**: Open (not merged)
- **Model hashes**: N/A (protocol boundary and diagnostic validation only; no ML models executed)

## Why this scope (open PR / branch overlap check)

At inspection time on `main` (`851376b73acc478903e254271c3fb775f9344ee8`), all 35 open PRs and active `agent/qwen-*` branches were checked:

- Issue #133 overlaps open PR #134 (`agent/qwen-issue-133`: `src/discovery/routes.mjs`, `tests/routes.test.mjs`).
- Issue #131 overlaps open PR #132 (`agent/qwen-issue-131`: `src/transport/benchmark.mjs`, `tests/benchmark.test.mjs`).
- Issues #129 and #127 are already merged on `main` via PR #130 and PR #128.
- Issue #123 is blocked by open PR #56 (`advisory/team-feedback`).
- Issue #126 is the integration review queue (PR #135 / #136).
- Issues #69–#109 each have a corresponding open PR.
- `package.json`, `.github/workflows/*`, `README.md`, `ROADMAP.md`, and `docs/protocols/CONTRACTS.md` are modified by open PRs (#56, #92, #94, #110, #136–#139) and were intentionally left untouched.

## Added files (zero overlap with open PRs or `agent/*` branches)

1. `src/evaluation/boundary-diagnostics.mjs`
   - `validatePeerDiagnostics`: validates exact `PeerLab.diagnostics()` key shapes, bounded `events` (<= 32, dense, monotonic `ms`), strict enum allowlists matching `src/transport/session.mjs`, serialized UTF-8 cap (<= 4096 bytes), and fail-closed rejection of control characters and sensitive material (`v=0`, `a=candidate:`, `a=ice-ufrag`/`a=ice-pwd`, `m=application`, `Bearer` tokens, URLs, 43-character peer IDs/tokens, PEM headers).
   - `validateDiscoveryDiagnostics`: validates exact `DiscoveryNode.resourceStats()` and `rateStats()` shapes, ceilings matching `DISCOVERY_RESOURCE_LIMITS`, `inFlight <= frames`, zero-identity/zero-frame invariants, `bytes <= frames * 3000`, and `rate.enabled === false => denied === 0`.
   - `buildBoundaryDiagnosticSnapshot`: produces a deeply frozen `synapse/eval/boundary-diagnostics/v1` snapshot from live `PeerLab` / `DiscoveryNode` instances or diagnostic objects.
   - `redactCloseReason`: fail-closed redaction returning `"[redacted]"` for non-strings, control characters, oversized strings, or sensitive patterns.
   - `createDeterministicPrng` / `verifyWireFrameFuzzResult`: seeded Mulberry32 PRNG and deterministic parser rejection verifier.
2. `tests/protocol-boundary.test.mjs`
   - 8 synthetic local tests covering:
     1. Seeded malformed-frame fuzz corpus (190+ cases including 160 deterministic mutations, prototype keys, UTF-8 multibyte 3000/3001-byte boundary) against `parseFrame`.
     2. `fragment` / `Parts` canonical base64, ordering, self-route, role, extra-field, UTF-8 validity, and `INTRO_LIMITS` bounds.
     3. `DiscoveryNode.receive` malformed frame rejection verifying 3 pre-reserve rejections (`null`, `42`, oversized multibyte UTF-8) vs 12 post-reserve rejections that release `inFlight` to `0`.
     4. `DiscoveryNode` `restrictedAdmission` provenance rejection for unauthenticated links and `restrictedDisclosure` literal-boolean fail-closed revocation.
     5. `DiscoveryNode` resource/rate limit override validation, reserved-class admission requirement, retained lifetime ceilings across `detach()`, burst exhaustion, and regressing-clock rejection.
     6. `LabChannel` inbound and outbound consent revocation fail-closed behavior (non-literal truthy returns, thrown errors, mid-flight revocation).
     7. `createCapabilityRequest` / `issueCapability` / `redeemCapability` fail-closed consent revocation including revocation during async `mint()`.
     8. Live `PeerLab` / `DiscoveryNode` `buildBoundaryDiagnosticSnapshot` validation plus negative redaction/leakage and counter-invariant checks.
3. `docs/evaluation/runs/EVAL-001-PROTOCOL-BOUNDARY-20261226.md` (this file).

## Exact commands and raw outcomes

### Baseline `npm test` (on `main` `851376b73acc478903e254271c3fb775f9344ee8`)

```text
# tests 249
# suites 0
# pass 249
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 15667.3004
EXIT=0
```

### New boundary suite (after adding files)

Command: `node --experimental-global-webcrypto --test tests/protocol-boundary.test.mjs`

```text
# tests 8
# suites 0
# pass 8
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 748.2501
BOUNDARY_EXIT=0
```

(Initial draft test #3 asserted `frames === 15` instead of `12` because `#reserve` rejects `null`, `42`, and the oversized multibyte UTF-8 frame before incrementing counters; the test was updated to assert `malformedWires.length - 3` explicitly.)

### Final `npm test` (existing scripts, `package.json` unmodified)

Command: `npm test`

```text
# tests 249
# suites 0
# pass 249
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 14222.8091
NPM_TEST_EXIT=0
```

### Foundation metadata validation

Command: `npm run validate:foundation`

```text
Foundation metadata valid: 20 requirements, 22 work items; 4 negative checks passed.
VALIDATE_EXIT=0
```

## Limitations and unresolved risks

- Synthetic local Node.js unit tests only; no browser, real WebRTC/ICE/TURN, WAN, physical device, energy, or production security testing was performed.
- `package.json` and `.github/workflows/*` were intentionally not modified to avoid merge conflicts with open PRs; therefore `tests/protocol-boundary.test.mjs` is not yet wired into `npm test` or GitHub Actions CI. It should be added to the test script after open PRs #136–#139 are reconciled.
- No existing requirement statuses, ADRs, roadmap claims, or historical evaluation results were altered.
- This PR does not close `EVAL-001` or `SEC-001`; independent review and owner acceptance remain required.
- Exact next task: reconcile open integration PRs (#136–#139) and wire `tests/protocol-boundary.test.mjs` into `npm test` and CI.
