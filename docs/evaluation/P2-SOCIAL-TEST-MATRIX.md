# P2 social acceptance matrix (proposed; not executed)
Traceability: STO-001 #9, STO-002 #10, SOC-001 #11, SOC-002 #12, SEC-001 #19, EVAL-001 #21.
| Case | Scenario | Required observation |
|---|---|---|
| S01 | Valid signed profile from pinned root | Same canonical public fields after signature verification |
| S02 | Wrong root/network, modified fields, expired, stale and conflicting sequence | Reject, no state change |
| S03 | Two same-origin tabs, concurrent updates and reload | Atomic high-water, no stale resurrection |
| S04 | Full/corrupt/missing store, removal and reopen | Explicit quota/storage failure, no silent overwrite; local deletion observed |
| S05 | Actual authenticated two-party profile exchange | Consent on both sides, no name-based trust; denied metadata not stored |
| S06 | Encryption key agreement vectors and transcript substitution | Known-answer interoperability, substitution rejected |
| S07 | Intended recipient vs unrelated key, ciphertext/header tamper | Only intended recipient decrypts; invalid data not persisted/acked |
| S08 | Duplicate delivery, same ID/different data, lost ack, restart | Idempotent durable acceptance; conflicting replay denied; bounded retry |
| S09 | Receiver offline, then returns | Explicit pending/expiry state, no false delivery receipt |
| S10 | Consent-bound ciphertext replica and retrieval | Holder stores only ciphertext, authorized recipient verifies recovered object |
| S11 | Corrupt, expired, unauthorized or lost replica | Explicit failure, no plaintext disclosure, bounded retained storage |
| S12 | Block/abuse and report review | Blocked traffic denied per policy, rate/size caps, no unconsented export |
| S13 | Device loss / root loss | Distinguish identity replacement from message recovery; no silent identity restoration |
| S14 | Physical heterogeneous devices and WAN | Actual environment recorded; no one-host substitution for required physical evidence |
Use Node WebCrypto/unit fixtures and real Chromium IndexedDB/WebRTC after interface review. Measure payload wire bytes, commit time, RTT, retries and storage footprint; do not log plaintext, keys, SDP, real user data or tokens. Retain failures and exact commit/environment. No test executed by this design document; no pass counts or accepted performance thresholds.

## Reference vectors (partial research evidence only)
Two synthetic ECDSA P-256 profile fixtures generated/verified with Node 22.16.0 WebCrypto and independently verified with Python cryptography 46.0.4. Both digests and root fingerprints matched. This checks fixture construction, not S01–S14 or a repository implementation. Exact proposed negative cases in ../protocols/P2-PROFILE-V1.md. CI remains unavailable.

## P2 profile storage research checkpoint — 2026-11-29
P2-01b proposed profile-store schema and explicit provision/observe/read/remove/close semantics in P2-PROFILE-STORE-V1.md. Research-only local reference: 12/12 Node tests, 2 independently checked committed signatures, modeled nested profile/discovery/frame 1012/1645/2887 bytes. No real IndexedDB, transport or P2 runtime verification; CI blocked.

## P2-02 research checkpoint — 2026-11-29
P2-02 research checkpoint: proposed direct profile exchange on an authenticated root-to-root link, independent admission/disclosure/receive consent, bounded discovery frame, no acknowledgment or forwarding. Twelve local Node reference tests passed using actual WebCrypto and simulated link/storage; real signed max-size profile/discovery/frame 1012/1645/2887 bytes. Local Chromium attempt blocked at loopback page navigation (ERR_BLOCKED_BY_ADMINISTRATOR); no WebRTC or IndexedDB evidence. See P2-PROFILE-EXCHANGE-V1.md and P2-PROFILE-EXCHANGE-RESEARCH-2026-11-29.md. CI and P1 gate remain blocked; no production implementation or dependency change.

## P2-03a research checkpoint — 2026-11-29
P2-03a cryptographic research: RFC 9180 HPKE Base (P-256/HKDF-SHA256/AES-128-GCM) evaluated as one-shot offline-capable candidate with separate signed encryption-key binding and sender signature proposed, not accepted. 9/9 isolated Node reference tests passed; Python independently reproduced the published A.3.1 vector. Replay and recipient-compromise limitations demonstrated; no full forward secrecy or deniability. Independent review, library assessment, exact message and key lifecycle contracts, real browser, durable replay, CI and gate disposition outstanding. See ADR-0009 and P2-E2EE-RESEARCH-2026-11-29.md.

## P2-03b research checkpoint — 2026-11-29
P2-03b research: proposed root-signed ECDH recipient certificate and signed opaque message envelope; current-only certificate policy, separate key roles, immutable retransmission identity, modeled conflict detection. 10/10 isolated Node reference tests passed (actual WebCrypto signatures, simulated history and opaque random ciphertext). Modeled maximum certificate/message/discovery/frame 636/1260/1383/1617 bytes. No combined HPKE seal/open protocol, durable replay, key custody or production implementation. CI and P1 gate remain blocked. See P2-MESSAGE-BINDING-V1.md and P2-KEY-BINDING-RESEARCH-2026-11-29.md.

## P2-03c research checkpoint
P2-03c research: combined previously tested single-shot HPKE subset, root-signed recipient certificate, sender signature, exact domain-separated info/AAD, simulated consent/current-key gates and bounded in-memory duplicate/conflict acceptance. Actual isolated Node 14/14 passed, 512-byte plaintext round trip produced 528-byte AEAD ciphertext, message/discovery/frame 1254/1377/1611 bytes at synthetic clock. No real transport, durable storage, independently approved crypto library or security review; not runtime code. See P2-INTEGRATED-MESSAGE-RESEARCH-2026-11-29.md. Next review protocol/library alternatives, prepare P2-04 durable receipt/outbox model; production work remains gate-blocked.

## P2-04a research checkpoint
P2-04a research: proposed signed delivery receipt and inbox/outbox transaction contract. Actual isolated Node 22.16.0 built-in experimental SQLite harness 12/12 tests passed, with on-disk commit/rollback, database handle close/reopen, immutable retries, signed ACK checks, quota, removal and clock high-water. Synthetic preverified opaque input only; single fixed sender/recipient in one database; no combined HPKE, physical crash/reboot, IndexedDB or network. No production dependency or DB change. See P2-DELIVERY-V1.md and P2-DELIVERY-RESEARCH-2026-11-29.md. CI/P1 gate and independent crypto review remain blocked.

## P2-04b research checkpoint
P2-04b research: actual signed HPKE objects, two separately scoped SQLite files, signed-byte digest receipts, commit before receipt, immutable retry after same-process reopen. Node v22.16.0 10/10 local reference tests passed. Concurrent calls may decrypt twice but one row/one plaintext release; postcommit consent loss suppresses receipt but cannot undo acceptance. Shared in-process keys, clock and policy; no WebRTC, IndexedDB, separate process, durable key custody or crash proof. See P2-PERSISTENT-DELIVERY-RESEARCH.md. P1 gate, CI, independent crypto review and product implementation still open.
