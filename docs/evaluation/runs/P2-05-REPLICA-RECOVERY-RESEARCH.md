# P2-05a offline replica reference evidence

Parent #55 head `4537617a75443a1e3754552c21d003ef1c2d987c`. Windows 11, Node v22.15.1, experimental built-in SQLite with DELETE journal and FULL synchronous mode. No npm dependency. The synthetic payload is 25 plaintext bytes and 53 encrypted bytes (12-byte nonce, 25-byte ciphertext, 16-byte authentication tag). Grant signatures are 64 bytes. The holder never receives the fixture decryption key.

```sh
node --test tests/research/offline-replication-reference.test.mjs tests/research/persistent-delivery-reference.test.mjs
```

22/22 passed, with zero failures or skips (12 new replica cases and 10 unchanged P2-04b cases). Cases include byte-identical recovery after closing/reopening the holder store without sender participation, wrong roles/pins/key, tampering, oversized objects, conflicts, idempotent retry, byte/object limits, quota enforcement across two handles, rollback and consent loss, expiry and purge, storage corruption, and wrong-scope reopen. The two handles are used by competing tasks in one event loop with synchronous writes. This checks shared quota state across handles and does not simulate simultaneous independent writers.

The sender and recipient are fixture principals. There is no authenticated network, parsed remote wire format, shared user data, real browser, separate process restart, or durability claim about crashes. The ciphertext is a test fixture rather than a P2-04b HPKE object. The baseline delivery tests run alongside this reference; integration with P2-04b is the next research slice. Time and consent come from in-memory policy. Offline revocation, metadata privacy, rollback of the clock or database, and crash recovery are open. This does not change any acceptance or phase verdict.

## P2-05b signed envelope and receipt checkpoint

Windows 11, Node v22.15.1, built-in experimental SQLite and WebCrypto. The new test loads unchanged P2-04b source after checking its Git blob ID (`c35a60ff3add20923a94097485779ddf9f363b75`, normalizing CRLF). It appends fixture exports in memory for this run and also runs the baseline's registered tests. No #55 fixtures or shared contract files changed. If the upstream fixture changes, the integration test fails explicitly until the adapter is reviewed. Run:

```sh
node --test tests/research/offline-replication-reference.test.mjs tests/research/offline-replication-delivery.test.mjs
```

25/25 passed, zero failures or skips: 12 replica, 10 inherited delivery and 3 recovery integration tests. The maximum fixture plaintext (512 bytes) produced a 1,254-byte signed HPKE envelope. After a same-process holder close and reopen, the recipient recovered byte-identical wire data and accepted it before signing a receipt. A repeat read after reopening the endpoints did not release plaintext twice, and the sender stayed unconfirmed until it processed the actual recipient receipt. The receipt binds the P2-04 signed-byte digest, distinct from the holder's raw-byte digest. At exact grant expiry, recovery failed while a direct delivery of the same envelope was still accepted. After recipient key rotation, a valid holder retrieval was rejected by recipient acceptance before persistence or receipt.

The fixture shares a process, test clock and key setup. Caller pins model an authenticated transport, and store reopen is not a process restart. No IndexedDB or WebRTC evidence, independent crypto review or production acceptance. No clock rollback, durable withdrawal or delegated-device behavior evaluated.

## P2-05c holder policy and size checkpoint

Same command and Windows 11 / Node 22.15.1 environment as P2-05b. 29/29 passed with no failures or skips: 16 holder, 10 inherited delivery and three recovery integration tests. New cases cover persisted time after rejected expiry, clock rollback on reopen, renewal only after purge, independent caller/consent/withdrawal checks, final release denial, corrupted expiry and oversized persisted rows, invalid quota configuration, and cap plus one. P2-04b still produces a 1,254-byte signed envelope for a 512-byte plaintext. The modeled 1,536-byte raw object measured 2,048 base64url characters, 2,598 discovery payload bytes and 2,778 framed bytes. The existing outer parser accepted the modeled frame without changing its caps. No actual transmission, peer authentication, withdrawal propagation, rollback of the SQLite file, or physical process restart was tested.

Development failures retained here for reproducibility: the first run exposed that Node's SQLite statement setter returns no statement (11/29 passed). After splitting construction and configuration, a test used an invalid fixture method for purge (28/29 passed). The corrected fixture calls the holder method directly, and the final run passed 29/29.

## P2-05d separate holder process checkpoint

Same research command, Windows 11 / Node 22.15.1: 32/32 passed with zero failures or skips (19 holder, 10 inherited delivery, three recovery integration). Three new tests launch a fresh local process for each holder operation using synthetic policy, public key, grant and ciphertext. They verify exact recovery after clean process exit, persisted expiry and clock rollback across launches, fail-closed reopen on missing store or wrong holder, prevention of duplicate provisioning, independent consent and role denial, and the limitation when a new process has not observed a withdrawal. The sender is not invoked during recovery. These tests do not execute the P2-04b endpoints in separate processes. No crash injection, simultaneous writes across processes, authenticated peer transport or browser storage was tested.

## P2-05e signed withdrawal policy option

Windows 11 / Node 22.15.1, real P-256 test signatures and SQLite. Run:

```sh
node --test tests/research/offline-replication-reference.test.mjs tests/research/offline-replication-delivery.test.mjs tests/research/offline-replication-withdrawal.test.mjs
```

38/38 passed, no skips or failures. The new six cases verify initial default denial, signed empty state, cutoff equality after reopen, idempotent replay, lower/conflicting sequence and cutoff rejection, wrong signer/scope, oversize, exact expiry, clock rollback, refresh, unseen withdrawal before expiry, and rejection of a corrupt or stale signed row restored without its sequence. This is a separate one-scope model with same-process reopen. It does not replace the holder policy, restore damaged storage, verify propagation or exercise a browser. The previous process restart and HPKE tests still execute as part of the combined run.

## P2-05f local framing checkpoint

Windows 11 / Node 22.15.1. Run:

```sh
node --test tests/research/offline-replication-reference.test.mjs tests/research/offline-replication-delivery.test.mjs tests/research/offline-replication-withdrawal.test.mjs tests/research/offline-replication-framing.test.mjs
```

44/44 passed, with zero failures or skips. The six new tests verify a byte-identical maximum-size round trip through the existing outer parser and SQLite holder, wrong local caller and rejected wire-supplied caller, size cap plus one, noncanonical encoding, duplicate fields and verb shape, outer session/sequence/size checks, and denial of substituted bytes without inserting a replica. The actual serialized put and get frames were 2,739 and 677 bytes for the test timestamps and sequence. This is a local parser/holder experiment. There is no registered discovery protocol, browser session, authenticated peer binding, or response encoding evidence.

## P2-05g dual-policy holder checkpoint

Same four-file command as P2-05f. Windows 11 / Node 22.15.1, 49/49 passed with no skips or failures. Five new cases cover valid ECDSA re-signing idempotency, wrong signature and conflicting equal sequence, the control-versus-snapshot availability difference, wrong-role denial without querying policy, withdrawal and freshness changes at final release, an expired-at-commit rollback, modeled clock skew and the standalone snapshot budget (346 bytes with maximum-width integer fields). Test status deliberately hides the distinction between known withdrawal and unavailable policy from the caller. No browser session, authenticated transport, snapshot exchange, cross-host clock measurement, or whole-database rollback test.

## P2-05h bounded response checkpoint

Same four-file command on Windows 11 / Node 22.15.1, 56/56 passed with no skips or failures. Seven new cases cover bound get/put responses, unsolicited and wrong peer/session/operation, incorrect grant/object/length or bytes, duplicate IDs and replay/conflict, timeout and fixed state bounds, opaque denial, and complete envelope sizes. The 1,536-byte get reply measured 2,300 payload and 2,464 frame bytes at maximum sequence. The separate full 512-byte refresh model measured 768 payload and 914 frame bytes. No actual peer binding, stateful transport replay, discovery registration, WebRTC or snapshot exchange. The first run passed 55/56 and exposed a missing transport-limit import in the size test. Correcting the fixture import yielded 56/56.

## P2-05i Chromium checkpoint

Windows 11, Node 22.15.1, Chrome 158.0.8127.37. With `CHROME_BIN` pointing to the local browser, run:

```sh
node tests/research/offline-replication-browser.mjs
```

Both modes passed (five requests injected control, seven fresh snapshot). Both used actual WebRTC with verified root bindings. Wrong-role get and put were denied. The sender link was closed before exact ciphertext recovery. Observed maxima were 2,574 payload bytes and 2,739 received frame bytes in both modes. Missing and stale snapshots denied only in the snapshot candidate. Known withdrawal denied in both modes. All exercised cases ran on one host, in one renderer page, using separate peer connections, fixture state and local snapshot installation. No physical device/WAN, persistent IndexedDB or end-to-end P2-04 receipt evidence from this harness. The 56/56 local reference tests remain separate.
## P2-05j async liveness and session-boundary checkpoint

Research code head `36d3fb3a64d7e71ec10f249e11d97951ca8476e1`; [GitHub Actions run 48228555278](https://github.com/Z23599848/Synapse/actions/runs/48228555278). Ubuntu 24.04, Node 22.16.0, Chrome 158.0.8127.88. The four-file reference suite passed 56/56. The Chromium WebRTC harness passed in both modes: 24 requests in injected-control and 25 in fresh-snapshot. Maximum discovery payload was 2,574 bytes and maximum received frame was 2,739 bytes.

The browser fixture exercises these boundaries on actual authenticated WebRTC peer bindings:

- A deterministic async boundary changes control withdrawal or grant expiry during object-digest work. The put returns opaque unavailable and does not commit a row.
- A second boundary changes policy immediately after the in-memory store commit. The current reply remains unavailable; after policy is restored, a retry returns stored.
- Before committing or queuing a successful reply, the handler rechecks authenticated peer binding, grant expiry and the active policy. The client checks the exact canonical request/result key sets, response operation, status, grant/object binding, length and recovered bytes.
- Replay IDs and request counts are scoped and bounded to 16 per authenticated session. A duplicate ID is denied within its session, a fresh authenticated session gets a fresh replay budget, and the seventeenth unique request is denied without growing the server set.
- A response is placed into the existing outbound authorization queue, then the session is closed while authorization is pending. The test observes one queued response, zero wire releases, a cancelled pending request and cleared pending state.

The browser fixture uses its own exact-size canonical decoder for the 1,536-byte replica object; the identity helper retains its smaller encoded-field cap. The result measures enqueue separately from actual frame receipt.

This remains a one-host, one-renderer research harness with synthetic principals, an in-memory holder row, local snapshot installation and a fixture clock. It does not exercise persistent IndexedDB, isolated browser contexts, physical/WAN paths, cross-process concurrency or an actual P2-04b receipt. Policy timing leakage remains open even though denial response shapes are uniform. No shared contract, production registration, gate or phase verdict changed.

## P2-05k persistent browser replica and P2-04b receipt checkpoint

Research head `32d6c077fe60610de0da62dac4ee461112934f72`; [GitHub Actions run 48315840721](https://github.com/Z23599848/Synapse/actions/runs/48315840721) passed on Ubuntu 24.04 with Node 22.16.0 and Chrome 158.0.8127.88. The four-file reference suite passed 56/56. Both Chromium WebRTC policy modes passed (24 injected-control requests and 25 fresh-snapshot requests); the maximum discovery payload was 2,574 bytes and the maximum received frame was 2,739 bytes.

The browser harness creates two isolated CDP BrowserContexts. It stores the byte-identical 1,254-byte signed P2-04b HPKE envelope in IndexedDB in one context, closes that page, and recovers the same bytes from a new page in the same context. A second isolated context reads no row. A mismatched digest is denied and repeating the identical write is idempotent. The adapter checks the unchanged P2-04b source blob before using its real endpoint acceptance and receipt fixture on the recovered wire. The recipient accepts 512 plaintext bytes into one row; the sender remains `sent-unconfirmed` until the actual receipt is acknowledged, then becomes `acknowledged`. The raw replica digest and P2-04b receipt digest are distinct (`gIKuI5DhCRmE_rjioWpgh9nRqKPZvWPvISYy7I7D2c8` and `E6JxCNaKb02FvEqOS_obWHs1v45448MOYR6WFxMldxc`).

This establishes page-reopen persistence and storage isolation within one Chromium process on one host. It does not establish crash durability, browser-process restart, separate physical devices, WAN behavior, or production integration; the P2-04b acceptance/receipt fixture runs in the research adapter. Synthetic principals and fixture policy time remain in use. Policy timing leakage remains open. No shared contract, production registration, gate or phase verdict changed.
