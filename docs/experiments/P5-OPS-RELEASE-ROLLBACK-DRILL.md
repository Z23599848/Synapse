# P5 Release Governance — Multi-Paxos signed release pinning, incident freeze/rollback, and operator-shutdown survival drill (#104)

Proposed P5 implementation stacked on `engineering/paxos-peerlab-leases` (`2ff259e9cf19a0470fea341d44330d45af0ac29a`, PR #94). Addresses OPS-001, GOV-001; refs #7/#22/#91/#93. No product gate closure.

## GOV-001 Cold-Start & Operator-Shutdown Dependency Inventory

| Dependency | Scope / Phase | Target Steady State | Current Lab Prototype Boundary |
|---|---|---|---|
| Static app shell (`index.html`, ESM files) | Cold-start bootstrap | Signed content-addressed `release.mjs` bundles replicated across community mirrors/peers (verified in `tests/release.test.mjs` alternate-origin test & `ops-release-drill`) | Ephemeral localhost `127.0.0.1` HTTP server in test harness |
| WebRTC SDP signaling | Peer mesh formation | In-band `PeerLab` introductions or decentralized relay peers once one peer is reachable | Localhost CDP harness relays signed SDP offer/answer blobs during test setup (`iceServers: []`) |
| Steady-state release pin governance | Post-bootstrap runtime | Zero operator servers: surviving Multi-Paxos quorum over `PeerLab` (`2/3` peers) holds durable IndexedDB logs and autonomously elects new leader on operator shutdown | Demonstrated directly in `tests/browser/ops-release-drill-smoke.mjs` via `Target.closeTarget` on Operator Tab 0 |
| Release signing authority | Manifest creation | Offline threshold/hardware signing keys separate from browser runtimes | Test harness holds ephemeral ECDSA `releaseAuthority` key in Node; browser tabs never hold release signing keys |

## OPS-001 Governance & Incident State Machine (`src/distribution/paxos-releases.mjs`)
- **`RELEASE_PUBLISH`**: Validates monotonic `sequence > highestSequence`, compatible protocol range (`minCompatibleProtocol <= protocol`), untrusted-lineage rejection (`networkId`/`signer`), and blocks new publishes during an active incident freeze (`release-frozen-incident`).
- **`RELEASE_INCIDENT_FREEZE`**: Records severity (`high`/`critical`), revokes `revokedSequence`, activates incident freeze, and falls back `activeSequence` to the highest unrevoked sequence if the active release was revoked.
- **`RELEASE_ROLLBACK`**: Explicitly switches `activeSequence` back to a verified non-revoked target manifest (`rollbackActive = true`).
- **`RELEASE_INCIDENT_RESOLVE`**: Clears incident freeze so patched releases (`seq=3`) can be published and enforced by `verifyActiveBundle` via `verifyRelease` (`src/distribution/release.mjs`) and `checkProtocolCompatibility`.

## Run
```sh
python tools/validate_foundation.py
node --experimental-global-webcrypto --test tests/ops-release-drill.test.mjs tests/release.test.mjs tests/consensus.test.mjs tests/consensus-leases.test.mjs
node tests/browser/ops-release-drill-smoke.mjs
```

## Verification
- CI (`ubuntu-26.04`, `Node v24.22.3`, `Google Chrome 158.0.8127.88`, PR #105 merge ref `e020597` of `26ed4ad`): `P5 release governance and operator shutdown drill` passed in `24s` (run `48217576740`, job `148009250652`: `validate_foundation.py` passed, `25/25` unit tests passed across release governance/release verification/consensus/leases, and `tests/browser/ops-release-drill-smoke.mjs` passed across 3 Chromium tabs with `operatorTerminated: true`, `survivingQuorumSize: 2`, `incidentFreezeReason: 'incident-frozen'`, `publishBlockedDuringFreeze: 'release-frozen-incident'`, `rollbackActiveSequence: 1`, `v1VerifiedAfterRollback: true`, `v2RejectedAfterRollback: true`, `v3VerifiedAfterPatch: true`, `v1RejectedAfterPatch: true`, `protocol1Compatible: false`, `protocol2Compatible: true`, `revokedSequences: [2]`, `activeSequence: 3`, `bitIdenticalSnapshotsAcrossSurvivingTabs: true`).
- Local Windows (`Node v22.15.1`, `Chrome/158.0.8127.37`): `validate_foundation.py` (`20` requirements, `22` work items, `4` negative checks), `25/25` unit tests, and `tests/browser/ops-release-drill-smoke.mjs` passed.
- See [P5 OPS verification run](../evaluation/runs/P5-OPS-20261209-ci.md) for run, job, and blob metadata.

## Limitations
- Closed 3-peer Multi-Paxos quorum (`CFT`) over localhost WebRTC (`iceServers: []`); open Internet NAT traversal / TURN fallback and hardware-backed offline release signing ceremonies remain separate work items. No gate closure without owner sign-off.
