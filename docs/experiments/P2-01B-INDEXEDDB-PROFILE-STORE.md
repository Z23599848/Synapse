# P2-01b IndexedDB profile-store research

**Status:** isolated research candidate. This is not production storage and does not close the P1 gate.

P2-01b proposes a bounded, opt-in local store for verified peer profiles. The design follows the profile-store contract proposed in [PR #55](https://github.com/Z23599848/Synapse/pull/55). Issue [#101](https://github.com/Z23599848/Synapse/issues/101) requests that P2 development proceed on the PR #94 stack while P1 remains open. This experiment keeps that boundary: it is under the research/p2-01b directory, has no product imports, and uses generated keys and profiles only.

## Candidate behavior

- A caller supplies a network pin, local root pin, IndexedDB factory, clock, and a synchronous allow() consent callback.
- Opening an absent database or missing scope does not silently provision it. Provisioning is explicit.
- Incoming profile wires are size checked, required to be canonical JSON, checked against the network and root pins, and verified with the root's P-256 signature before storage.
- A single scope row carries a monotonic revision, clock high-water mark, and root-sorted profile rows. Reads revalidate persisted profile signatures.
- Mutations use IndexedDB read/write transactions with strict durability, compare the stored snapshot before replacing it, and retry conflicts at most three times.
- Profile observation accepts an optional synchronous per-operation authorization callback. It is rechecked after verification and immediately before the row put inside the transaction, so a peer-specific receive policy can remain separate from local storage consent.
- Consent is checked on open and around profile verification and commit. A failed consent check, signature check, clock check, quota check, or transaction does not intentionally advance the scope revision.
- Removal replaces a profile wire with a compact tombstone. Tombstones count toward the 32-row limit and need explicit readmission at a higher sequence.
- Active profile wires are limited to 1,024 UTF-8 bytes each; the scope limit is 32,768 active-wire bytes and 32 rows including tombstones.
- Persisted schema errors and signature mismatches fail closed. The candidate does not repair or discard corrupt state automatically.

The implementation is research/p2-01b/profile-store.mjs. Its page fixture and harness are separate files in the same directory. The harness starts a clean Chromium profile, serves only the research fixture over loopback, and uses two same-origin tabs to exercise real IndexedDB transactions.

## Running the experiment

On Linux or macOS with Node 22.16.0+ and Chrome/Chromium, set SYNAPSE_P2_PROFILE_LAB=1 and run node research/p2-01b/run-browser.mjs.

In PowerShell, set the environment variable with $env:SYNAPSE_P2_PROFILE_LAB = '1', then run node research/p2-01b/run-browser.mjs.

The opt-in workflow is .github/workflows/p2-01b-profile-store.yml. It runs for changes under this research directory when the PR targets engineering/paxos-peerlab-leases.

The experiment covers explicit provisioning, consent denial, signature rejection, read and reopen, a forced two-tab compare-and-commit conflict, consent revocation before commit, transaction abort rollback, removal and readmission, clock rollback, row and wire limits, tombstone capacity, and corrupted persisted state.

## Limits and follow-up

This is evidence about browser behavior in a controlled Chromium run. It does not establish power-loss durability, cross-browser behavior, storage availability after quota eviction or private browsing, production migration, user-facing consent UX, network profile discovery, or integration with identity/release policy. The browser's strict durability request is not a guarantee about the device or filesystem.

The 32-row and 1,024-byte per-wire limits mathematically cap active wires at 32,768 bytes, so the aggregate limit is a defensive persisted-state check rather than an independently reachable limit when both per-row and row-count checks hold. The run reports measured maximum wire and aggregate sizes for the generated maximum-field fixtures.

No runtime implementation or P2 completion claim follows from this experiment. Any promotion requires P1 gate closure, review of the P2 contract, production integration design, broader browser testing, and separate acceptance evidence.

## Run evidence

The first Chromium run passed all nine cases on PR head 307ecfa5a0f163eb77d64ea5e41e95a8a5321ae8. GitHub Actions run [48216444812](https://github.com/Z23599848/Synapse/actions/runs/48216444812) checked out merge ref 3e24ca2f1016d8c25dee3b795ba4cc1d9a748d72, combining that head with base 2ff259e9cf19a0470fea341d44330d45af0ac29a. Runtime was Node 22.16.0 and Chrome 158.0.8127.88 on Ubuntu 26.04.

The run confirmed the two-tab conflict path retried at attempts 0, 0, then 1. Maximum generated profile wire size was 975 bytes. With 32 rows including a removal tombstone, active stored wires used 30,215 bytes. The product runtime was unchanged.
