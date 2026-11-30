# P2-05a offline replica reference evidence

Parent #55 head `4537617a75443a1e3754552c21d003ef1c2d987c`. Windows 11, Node v22.15.1, experimental built-in SQLite with DELETE journal and FULL synchronous mode. No npm dependency. The synthetic payload is 25 plaintext bytes and 53 encrypted bytes (12-byte nonce, 25-byte ciphertext, 16-byte authentication tag). Grant signatures are 64 bytes. The holder never receives the fixture decryption key.

```sh
node --test tests/research/offline-replication-reference.test.mjs tests/research/persistent-delivery-reference.test.mjs
```

22/22 passed, with zero failures or skips (12 new replica cases and 10 unchanged P2-04b cases). Cases include byte-identical recovery after closing/reopening the holder store without sender participation, wrong roles/pins/key, tampering, oversized objects, conflicts, idempotent retry, byte/object limits, quota enforcement across two handles, rollback and consent loss, expiry and purge, storage corruption, and wrong-scope reopen. The two handles are used by competing tasks in one event loop with synchronous writes. This checks shared quota state across handles and does not simulate simultaneous independent writers.

The sender and recipient are fixture principals. There is no authenticated network, parsed remote wire format, shared user data, real browser, separate process restart, or durability claim about crashes. The ciphertext is a test fixture rather than a P2-04b HPKE object. The baseline delivery tests run alongside this reference; integration with P2-04b is the next research slice. Time and consent come from in-memory policy. Offline revocation, metadata privacy, rollback of the clock or database, and crash recovery are open. This does not change any acceptance or phase verdict.
