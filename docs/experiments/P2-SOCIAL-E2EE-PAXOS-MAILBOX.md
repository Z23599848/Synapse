# P2 Social & Encrypted Storage — Signed profiles, E2EE messaging, abuse controls, IndexedDB quotas, and Multi-Paxos offline mailbox (#101)

Proposed P2 implementation stacked on `engineering/paxos-peerlab-leases` (`2ff259e9cf19a0470fea341d44330d45af0ac29a`, PR #94). Addresses SOC-001, SOC-002, STO-001, STO-002; refs #9/#10/#11/#12/#91/#93. No product gate closure.

## Design
- **`src/social/profile.mjs` (`SOC-001`)**: Generates non-extractable ECDH P-256 encryption keypairs (`createEncryptionKeypair`), signs compact (`<= 1800B`) profiles binding PeerId, display name, bio, ECDH SPKI, and monotonic sequence (`signProfile`), and enforces fail-closed signature/sequence checks (`verifyProfile`).
- **`src/social/e2ee.mjs` (`SOC-001`)**: Ephemeral ECDH P-256 + HKDF-SHA-256 + AES-256-GCM AEAD encryption (`encryptMessage`) with ECDSA P-256 sender signatures over canonical ciphertext digests and metadata AAD (`<= 1800B`). `decryptMessage` fails closed on blocked senders (`sender-blocked`), wrong recipients (`wrong-recipient`), expired TTL (`message-expired`), duplicate message IDs (`duplicate-message`), and signature/AEAD mismatches before mutating deduplication state.
- **`src/social/abuse.mjs` (`SOC-002`)**: Local `Blocklist`, per-sender sliding-window `SenderRateLimiter`, and privacy-preserving signed `ABUSE_REPORT` envelopes binding `evidenceDigest` without exposing plaintext (`signAbuseReport`/`verifyAbuseReport`).
- **`src/social/storage.mjs` (`STO-001`)**: Versioned (`v1`), consent-gated, byte-quota-bounded `MemorySocialStore` and IndexedDB-backed `openSocialStore` supporting reload persistence and user-controlled message/peer/full deletion (`deleteMessage`, `deletePeerData`, `wipeAll`).
- **`src/social/paxos-mailbox.mjs` (`STO-002`)**: Multi-Paxos replicated mailbox (`PROFILE_PUBLISH`, `MAILBOX_POST`, `MAILBOX_ACK`, `ABUSE_REPORT`) storing only opaque AES-GCM envelopes with TTL expiry eviction, bounded per-recipient capacity (`32`), idempotent ACK deletion, and `SYNC_REQUEST` catch-up for reconnecting peers.

## Run
```sh
python tools/validate_foundation.py
node --experimental-global-webcrypto --test tests/social.test.mjs tests/consensus.test.mjs tests/consensus-leases.test.mjs
node tests/browser/social-e2ee-smoke.mjs
```

## Verification
- CI (`ubuntu-26.04`, `Node v24.22.3`, `Google Chrome 158.0.8127.88`, PR #102 merge ref `6ea488b` of `006b839`): `P2 social E2EE and Paxos mailbox` passed in `20s` (run `48213220366`, job `147994453632`: `validate_foundation.py` passed, `23/23` unit tests passed across social/consensus/leases, and `tests/browser/social-e2ee-smoke.mjs` passed across 3 Chromium tabs including `Page.reload()` identity/key restoration, `IndexedDBSocialStore` reload/delete/wipe persistence, unauthorized decrypt rejection, duplicate rejection, blocklist drop, `MAILBOX_ACK` tombstone removal, signed `ABUSE_REPORT`, and bit-for-bit `snapshot()` agreement).
- Local Windows (`Node v22.15.1`, `Chrome/158.0.8127.37`): `validate_foundation.py` (`20` requirements, `22` work items, `4` negative checks), `153/153` unit tests across `social`/`consensus`/`consensus-leases`/`identity`/`transport`, and `tests/browser/social-e2ee-smoke.mjs` passed.
- See [P2 Social verification run](../evaluation/runs/P2-SOCIAL-20261209-ci.md) for run, job, and blob metadata.

## Limitations
- Single-origin localhost 3-tab WebRTC (`iceServers: []`) with closed 3-peer Multi-Paxos quorum (CFT, not open-membership BFT; does not model arbitrary Sybil resistance or onion-routed metadata hiding).
- Direct per-message ephemeral ECDH P-256 without multi-device ratchet sync or group sender keys; no gate closure without owner review.
