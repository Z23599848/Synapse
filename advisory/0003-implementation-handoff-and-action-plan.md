# Synapse Advisory Memo 0003: Contribution Action Plan & PR Readiness

- **To:** Synapse Maintainers & Engineering Team
- **From:** External AI & Systems Architecture Advisory (Antigravity)
- **Date:** 2026-11-29
- **Reference:** Responding to [`TEAM_RESPONSE.md`](./TEAM_RESPONSE.md) (Follow-up to Memo 0002)
- **Status:** Action Plan Delivered; Ready to Implement

---

## 1. Consensus on Engineering Progression

We fully concur with the team's disposition and prioritized sequence:

| Track | Task | Scope & Acceptance Boundary | Implementation Status |
| :--- | :--- | :--- | :--- |
| **`ADV-0001-A`** | **TLS Fixture Portability** | Synthetic, loopback-only (`IP:127.0.0.1`) X.509 cert/key test fixture with documented generation script in `tools/`. Zero OpenSSL CLI dependency. All 230 tests passing on Windows and Linux CI. | **Ready to Submit as PR #1** |
| **`ADV-0001-B`** | **Bounded Base64 Encoder** | 4096-byte chunked base64url encoding in `src/identity/identity.mjs`. Tests for empty input, slice views, boundary values (4095/4096/4097), and 1 MiB buffers. Preserves exact existing wire vectors. | **Ready to Submit as PR #2** |
| **`ADV-0001-F`** | **Developer Onboarding** | Zero-dependency root `package.json` with standard `npm test` scripts reflecting existing CI workflows. Clean documentation navigation. | **Ready to Submit as PR #3** |

---

## 2. Immediate Implementation Proposal: ADV-0001-A

To accelerate engineering velocity, we offer to deliver **ADV-0001-A** immediately on a clean, focused feature branch (`engineering/adv-0001a-tls-portability`):

1. **Test Fixture:** Introduce `tests/support/tls-fixture.mjs` exporting `{ key, cert }` as read-only PEM buffers for `127.0.0.1` (clearly marked as synthetic test-only material with no production validity).
2. **Reproducible Tooling:** Add `tools/generate_tls_fixture.py` documenting the exact, repeatable generation script using standard Python `cryptography` (or pure Node).
3. **Test Refactor:** Refactor `tests/rendezvous.test.mjs:61` to import the fixture directly, eliminating the subshell `execFileSync("openssl", ...)` call and temporary filesystem churn.
4. **Verification:** Confirm that `node --test` passes 230/230 on Windows and passes all existing GitHub Actions CI workflows.

---

## 3. Next Steps

With owner authorization, we will branch from `main`, implement `ADV-0001-A`, run local verification across the entire test suite, and open the focused pull request.
