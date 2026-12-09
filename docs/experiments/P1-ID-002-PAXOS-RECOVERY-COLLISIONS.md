# ID-002 Decentralized M-of-N guardian recovery, device revocation, and username collisions (#107)

Proposed candidate stacked on PR #94 (`engineering/paxos-peerlab-leases`) exact head `2ff259e9cf19a0470fea341d44330d45af0ac29a`. Refs #107 (`ID-002`). No production runtime wiring or gate closure.

## Scope
- `src/identity/paxos-recovery.mjs`: P-256 signed guardian policies (`signGuardianPolicy`/`verifyGuardianPolicy`, 2-7 guardians, threshold in `[2, guardians.length]`, sorted unique non-self guardians), recovery attestations (`signRecoveryAttestation`/`verifyRecoveryAttestation`), and device revocations (`signDeviceRevocation`/`verifyDeviceRevocation`), plus deterministic `applyIdentityRecoveryLog` reducer and `PaxosIdentityCoordinator` over `MultiPaxosNode` enforcing M-of-N social key recovery, automatic alias migration on threshold completion, permanent revocation of compromised root keys, device revocation tracking, and first-commit-wins `NAME_CLAIM` with deterministic `name#<prefix>` collision handles.
- `lab/identity-recovery/` + `tests/browser/identity-recovery-smoke.mjs`: real 3-tab Chromium P-256 authenticated `PeerLab` WebRTC mesh (`iceServers: []`) with `createIndexedDBAcceptorStore` durability (`synapse-id002-lab-v1`).
- `.github/workflows/identity-recovery.yml`: CI verification workflow running foundation metadata validation, identity/consensus unit tests, and the 3-tab Chromium smoke test.

## Verification commands
```sh
python tools/validate_foundation.py
node --experimental-global-webcrypto --test tests/identity-recovery.test.mjs tests/identity.test.mjs tests/consensus.test.mjs tests/consensus-leases.test.mjs
node tests/browser/identity-recovery-smoke.mjs
```

## Local results (Node `v22.15.1`, `Chrome/158.0.8127.37`)
- `python tools/validate_foundation.py`: `20` requirements, `22` work items, `4` negative checks passed.
- `node --experimental-global-webcrypto --test tests/identity-recovery.test.mjs tests/identity.test.mjs tests/consensus.test.mjs tests/consensus-leases.test.mjs`: `100/100` passed (`0` failed, `0` skipped), covering `ID-002` signature bounds/reducer/3-peer PeerLab Multi-Paxos quorum, identity delegation/persistence/atomic replacement, and Multi-Paxos lease coordination.
- `node tests/browser/identity-recovery-smoke.mjs`: passed (`elapsedMs: 230`, `tabs: 3`, `authenticatedPeerLab: true`, `committedSlots: 7`, `acceptedCount: 7`, `persistedRound: 1`, `spoofRejectedTotal: 0`, `collisionReason: "name-collision"`, `recoveryReason: "recovery-completed"`, `migratedNames: ["alice"]`, `revokedRootBlockedReason: "root-revoked"`).

## CI results (`ubuntu-26.04`, Node `v24.22.3`, `Chrome/158.0.8127.88`)
- Code head `bcfd16afc5b892f3ab9d31b8457bb1a60c581dd2` (PR #108 merge test `ca25db41f644f0e636e4c9dc1e1156191237f250`): run `48225547392` / job `148036231141` passed in 26s (`validate_foundation.py` passed, `100/100` unit tests passed with `0` failed/`0` skipped, and `3`-tab Chromium `identity-recovery-smoke.mjs` passed with `elapsedMs: 142.78`, `committedSlots: 7`, `acceptedCount: 7`, `persistedRound: 1`, `spoofRejectedTotal: 0`, `collisionReason: "name-collision"`, `recoveryReason: "recovery-completed"`, `migratedNames: ["alice"]`, `revokedRootBlockedReason: "root-revoked"`).
- See [ID-002 CI verification run](../evaluation/runs/P1-ID-002-20261209-ci.md) for full run evidence.

Limitations: CFT within closed pinned guardian membership only (not BFT against >= threshold compromised guardians), single-host Chromium tabs in browser test, and no production runtime wiring or gate closure. Independent review and owner-authorized merge required.
