# Paxos PeerLab and lease coordination CI verification — 2026-12-09 UTC

Work #93 / draft PR #94. Refs #91, #14 (CMP-002), #18 (AI-004), #19 (SEC-001), #20 (SEC-002), #21 (EVAL-001) and ADR-0007.
Tested code head `9e1872123095dc3475dc94d6fcf1118bd45d9697`; parent PR #92 (`engineering/paxos-consensus`) head `ee353ae42f0c7ac7a8c3f7c73caa7b2092c0fc69`.

## GitHub Actions CI (`ubuntu-26.04`)

GitHub Actions checked out PR merge test `70633df` (merging `9e1872123095dc3475dc94d6fcf1118bd45d9697` into `ee353ae42f0c7ac7a8c3f7c73caa7b2092c0fc69`). Workflow `.github/workflows/consensus-peerlab.yml`, Node.js `v24.22.3`, `Google Chrome 158.0.8127.88`, Python `3.14.4`.
Run https://github.com/Z23599848/Synapse/actions/runs/48207162161 ; job `147973854998`, conclusion `success` (13s):

1. `python3 tools/validate_foundation.py`: `20` requirements, `22` work items, `4` negative checks passed.
2. `node --experimental-global-webcrypto --test tests/consensus.test.mjs tests/consensus-leases.test.mjs`: `18/18` passed, `0` failed.
3. `node tests/browser/paxos-peerlab-smoke.mjs` (`Chrome/158.0.8127.88`, `authenticatedPeerLab: true`): `3/3` scenarios passed:
   - `authenticatedLeaseQuorum`: `25.46 ms`, `committedSlots: 2`, `conflictRejected: "lease-active-conflict"`
   - `failoverAndReassign2of3`: `200.85 ms`, `committedSlots: 5`, `finalLeaseStatus: "completed"`, `spoofRejectedTotal: 0`
   - `indexedDbReloadDurability`: `persistedRound: 2`, `acceptedCount: 5`, `stalePreparePromised: false`, `nackEmitted: true`

Tested blobs at `9e1872123095dc3475dc94d6fcf1118bd45d9697`:
- `.github/workflows/consensus-peerlab.yml`: `a939694cfb167e62be48a104b3554fb460b1a325`
- `src/consensus/peerlab-bridge.mjs`: `29445e3af27958f9158e5ed1f1bda9f4a0928955`
- `src/consensus/lease-coordinator.mjs`: `93aabb4bab1fce5f6a1a7052e5ea7c8051e9bfa4`
- `lab/paxos-peerlab/index.html`: `4ec7347fa8a087415794feef25a6e33b54cb673c`
- `lab/paxos-peerlab/app.mjs`: `185ad96e0cca31219939bb2f646f3456363534ab`
- `tests/consensus-leases.test.mjs`: `d4a90f79f7411afe5d7fae3829b320af961d8d43`
- `tests/browser/paxos-peerlab-smoke.mjs`: `a345e55c88f5fa27ea60cc3a61a9e18d710d790f`

## Local Windows verification

- `python tools/validate_foundation.py`: `20` requirements, `22` work items, `4` negative checks passed.
- `npm.cmd test` (Node `v22.15.1`): `251/251` passed (`0` failed), including `12/12` `tests/consensus.test.mjs` and `6/6` `tests/consensus-leases.test.mjs`.
- `node tests/browser/paxos-peerlab-smoke.mjs` (`Chrome/158.0.8127.37`): `3/3` scenarios passed (`authenticatedLeaseQuorum`: `96.52 ms`; `failoverAndReassign2of3`: `304.52 ms`; `indexedDbReloadDurability`: `persistedRound: 2`, `acceptedCount: 5`, `stalePreparePromised: false`, `nackEmitted: true`).

## Scope limits

CFT within closed pinned membership only (not BFT against compromised insiders), single-host Chromium tabs in browser test, and no production runtime wiring or gate closure. Documentation-only reconciliation after tested code `9e18721`.
