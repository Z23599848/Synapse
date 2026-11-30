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
