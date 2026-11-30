# P2-05a offline replica authorization and recovery (research proposal)

STO-002 [#10](https://github.com/Z23599848/Synapse/issues/10), acceptance cases S10/S11. Parent: P2-04b in [#55](https://github.com/Z23599848/Synapse/pull/55) at `4537617a75443a1e3754552c21d003ef1c2d987c`. This is an isolated reference. Product work remains subject to P1 disposition and independent crypto review.

## Roles and authorization

The sender holds an immutable recipient-encrypted object. A recipient grants one independently pinned sender permission to store that exact object with one opted-in holder, and reserves retrieval for itself. The network, holder, sender and recipient pins, object ID, SHA-256 digest of the exact stored bytes, validity interval, and operation roles are part of a domain-separated recipient signature. Verify against the independently configured recipient key and authenticated caller. Do not derive authorization from a display name, a self-supplied key or possession of the grant alone. Holder-local opt-in is an additional requirement on both paths.

The holder receives opaque encrypted bytes and visible routing metadata. It holds no message decryption key. A successful put means the holder stored bytes, and a successful get means it returned bytes. The recipient still needs to verify and accept the recovered message under P2-04 before it can issue a delivery receipt. The replica's raw-byte digest serves storage integrity and is distinct from the signed-byte digest in the P2-04 receipt.

## State and retention

Scope the database to the network and holder, and key each row by recipient, sender and object ID. Read current time and consent before returning bytes. Reject corrupted rows. At expiry the replica is immediately ineligible even if the row is still on disk. Explicit cleanup frees quota. A holder that observes consent withdrawal stops new puts and reads, while retention cleanup remains a separate action. Do not promise remote deletion, global revocation or availability from a disconnected holder.

After verifying authorization, size and the signed digest, reserve byte and object quota in the same transaction as insertion. The budget applies to the holder and to each recipient. An exact retry is idempotent, and new grant fields or different bytes under the same scoped ID conflict while the row is retained. Do not evict live rows to accept a write. The P2-05a object limit was 1,024 bytes. The reference allows five seconds maximum grant lifetime, and default quotas of eight objects/4,096 bytes at the holder and four objects/2,048 bytes per recipient. Quotas count ciphertext payload, not physical disk usage. Expired rows count until purged.

## P2-05b reference integration

The holder stores the exact canonical P2-04b signed envelope bytes. The test bridges the pinned 32-byte principals and 16-byte message ID to the holder's hex representation and signs the separate replica grant with the same synthetic P-256 recipient root. The holder cap is 1,536 bytes in this increment, matching P2-04b's envelope bound. The largest plaintext permitted by that fixture (512 bytes) produced a 1,254-byte envelope. Holder grant expiry and message/certificate expiry are distinct. The fixture sets the grant to expire no later than the envelope. The holder does not verify the envelope or its recipient key certificate. Recipient acceptance still enforces the current key after recovery, even while a holder's locally valid grant permits retrieval.

## Remaining interface questions

- Decide the encoded transport framing and how to provision separate sender, recipient and holder trust in a real session.
- Use independently authenticated sender/recipient transport principals and choose whether delegated devices may exercise each operation. Decide what key rotation, verified withdrawal and clock rollback mean for a persisted grant.
- Determine metadata retention, transport disclosure, byte and object caps, cleanup rules and rate limits before a product interface. Evaluate real IndexedDB transactions and restart, concurrent writers, and data recovery separately.

The first reference used synthetic Ed25519 grants and an AES-GCM ciphertext fixture. The current reference uses synthetic P-256 grants with both the storage-only AES-GCM fixture and the inherited signed HPKE fixture. These choices do not select a production protocol. See [reference evidence](../evaluation/runs/P2-05-REPLICA-RECOVERY-RESEARCH.md).

## P2-05c holder policy and size checks

The reference now uses canonical base64url principals/digests (32 bytes) and object IDs (16 bytes) directly, with no hex adapter. The grant binds the pinned P-256 recipient root, network, holder, sender, exact stored object, and put/get roles. Sender admission, holder consent and locally observed recipient withdrawal are independently evaluated. Recheck those policies before the synchronous holder returns bytes. An offline holder cannot act on withdrawal it has not learned. Authenticated caller pins and withdrawal state remain fixture inputs.

The holder samples time on entry and persists a holder-wide high-water mark before checking grant liveness. An authenticated observation at expiry invalidates that grant after clock rollback, even when the operation was rejected and the store has reopened. Protecting an intact database against a regressing clock differs from protecting a rolled-back or replaced database. No physical crash or independently advancing peer clocks are modeled. The reference keeps no per-object tombstone. After purge a genuinely fresh, valid grant can store the object again, while the expired grant cannot. Cleanup is explicit and does not prove erasure from other holders.

The SQLite query projects only bounded blobs into Node and compares stored expiry to the signed grant before release. It checks byte and object budget configuration and refuses a 1,537-byte put. For a proposed JSON wrapper, a 1,536-byte object encodes to 2,048 base64url characters, resulting in a 2,598-byte discovery payload and a 2,778-byte outer frame at the modeled field widths. Both fit the existing 3,000-byte discovery payload and 4,096-byte frame limits. The outer parser was exercised, but the wrapper is not a registered discovery operation and it has not been sent over WebRTC. Negotiated limits and the real codec remain open.

## P2-05d holder process restart and next boundary

Provisioning explicitly creates a fresh store and fails if the path already exists. Ordinary open verifies the expected holder/network scope and clock state. A missing store fails instead of silently provisioning another database with a reset clock. The subprocess reference verifies these behaviors across clean exits and new Node processes in a trusted fixture directory. It does not model abrupt termination, competing processes, adversarial filesystem replacement or protection against rollback of the database itself.

Each subprocess independently receives its local policy inputs. Supplying locally observed withdrawal denies release; a later process without that observation can still release ciphertext while the grant is live. This is a limitation, not an approved recovery policy. Before a browser experiment, propose pinning the caller to the verified root-as-transport-peer binding at both endpoints (sender for put, recipient for get). Keep delegated device principals out of that initial slice. Decide with the platform owner whether local verified withdrawal must be durably provisioned before enabling the holder, and how a missing or stale snapshot fails. Do not infer a withdrawal from the message's key rotation or accept a caller-supplied identity as proof of its role.

## P2-05e policy option: fresh, durable withdrawal snapshot

An isolated policy experiment compares against the previous fixture's injected withdrawal flag. Require a recipient-signed snapshot scoped to the network, holder, and recipient root. Verify a separate signature domain, canonical encoding and a 512-byte cap. A snapshot has a strictly positive increasing sequence, issue and expiry times, and a nullable inclusive issuance cutoff. The cutoff revokes all grants issued at or before that time in the scope. Once set, a newer snapshot cannot lower or clear it. Equivalent replay of the same signed wire is idempotent. A conflicting sequence, foreign signer/scope, stale snapshot, missing snapshot or corrupt local record fails closed. The time floor persists across reads and reopen.

The fixture uses a five-second maximum snapshot lifetime as a test parameter. Requiring freshness bounds the time during which an offline holder may act on an earlier observation, but sacrifices availability once the snapshot expires even when the object and grant remain live. A fresh snapshot can still predate a withdrawal the holder has never received. This option does not provide immediate propagation, clock synchronization, rollback protection for the whole database or a strategy for recovering corrupt state. A cutoff is coarse and may revoke unrelated grants. No mechanism for issuing, exchanging or refreshing snapshots has been adopted. The snapshot model is not wired into the replica holder.

## P2-05f local framing experiment

The research decoder accepts put/get requests with a version, operation, canonical 16-byte request ID, recipient-signed grant and signature. Only put carries encoded replica bytes. The existing P1 outer parser checks session, sequence and byte limits first. The isolated decoder checks member order, unknown or duplicate keys, canonical base64url, exact pin/ID/signature widths, and encoded and decoded object size before calling the holder. It takes the caller pin as a fixture parameter separate from the wire. The holder still verifies grant signature, role, policy and object digest. A malformed request does not change the replica store.

For the measured fixture with short timestamps and sequence, the 1,536-byte object produced a 2,739-byte put frame. The get request was 677 bytes. The earlier 2,778-byte maximum-width model remains the conservative put budget for those fields. The experiment exercises only the local request and holder paths. It does not define a reply codec, register either operation with discovery, establish real caller provenance, or choose a withdrawal policy. The browser experiment still needs those interface decisions.

## P2-05g comparison at the holder boundary

Both modes run against the same local holder model. **Control** injects a local withdrawal flag. **Candidate** uses a fresh, verified recipient snapshot. A fresh signed empty state permits normal grant checks. Missing, stale or corrupt state maps to internal policy unavailability, while a verified cutoff yields known withdrawal. The external fixture exposes the same unavailable status for both and a wrong caller role. The holder checks policy before and after the modeled commit/release boundary. These checks do not measure a WebRTC send race or recall bytes already released.

Snapshot identity is the canonical signed body. A second valid ECDSA signature over the same body is idempotent and does not overwrite the stored wire. A different body at the same sequence is rejected. The holder evaluates freshness on its own clock. A simulated issuer 100 ms ahead produced a future snapshot, denied until the holder reached the signed issue time. No production skew budget is selected.

The recipient must independently pin the holder and the holder must provision the recipient verification key before accepting a snapshot. A refresh needs an independently authenticated provisioning path and a new signed sequence before the previous validity window ends. If a channel or fresh state is unavailable, the candidate denies replica access. No discovery announcement or bundled refresh is proposed. The maximum-width standalone snapshot measured 346 bytes under the 512-byte cap, including the 86-character signature. Browser framing, reply handling and provisioning channel design remain separate.

## P2-05h response correlation

The research result carries the original request ID and operation. A successful result also binds the expected grant digest, object digest and raw length. A get result must supply canonical bytes of that exact length and digest. A put result reports only holder storage, with no object bytes or delivery receipt. A denial carries only the operation and generic unavailable status, without policy details or object metadata.

The requester model takes a trusted local/remote peer binding, session and next P1 sequence as inputs. It checks them before correlating a response. It holds at most four pending requests, expires them after five seconds, and retains at most 16 ID records per session, including expired and completed records. These are test bounds. Duplicate IDs, unsolicited responses, late responses, exact replay and conflicting responses are rejected. A bad response does not consume a pending request. A completed entry holds a digest rather than the reply bytes, and the model fails closed when the session ID budget is exhausted. It does not implement a holder-side request replay window or select session rollover rules.

At the current 1,536-byte object cap, the maximum get response measured 2,300 payload bytes and 2,464 outer frame bytes at the widest sequence tested. A separate proposal to frame a 512-byte snapshot as base64url measured 768 payload and 914 frame bytes. Both fit the current 3,000/4,096 limits and are separate messages. No chunking, message registration, snapshot refresh transport or actual authenticated channel is implemented in this experiment.
