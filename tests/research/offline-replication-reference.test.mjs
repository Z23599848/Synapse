import test from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, createHash, generateKeyPairSync, randomBytes, sign, verify } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// Isolated reference: synthetic peer pins, one local policy, no transport.
const domain = "synapse/research/p2-05/replica-grant/v1";
const fields = ["network", "holder", "sender", "recipient", "id", "digest", "issued", "expires"];
const pin = /^[0-9a-f]{64}$/;
const objectId = /^[0-9a-f]{32}$/;
const maxLifetimeMs = 5_000;
const maxObjectBytes = 1_024;
const fingerprint = key => digest(key.export({ type: "spki", format: "der" }));
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const grantBytes = grant => Buffer.from(JSON.stringify([domain, "put/get", ...fields.map(k => grant[k])]));

function validGrant(grant, signature, recipientKey) {
  return grant && Object.keys(grant).length === fields.length &&
    fields.every(key => Object.hasOwn(grant, key)) &&
    ["network", "holder", "sender", "recipient", "digest"].every(key =>
      typeof grant[key] === "string" && pin.test(grant[key])) &&
    typeof grant.id === "string" && objectId.test(grant.id) &&
    Number.isSafeInteger(grant.issued) && Number.isSafeInteger(grant.expires) &&
    grant.issued >= 0 && grant.expires > grant.issued &&
    grant.expires - grant.issued <= maxLifetimeMs &&
    Buffer.isBuffer(signature) && signature.length === 64 &&
    verify(null, grantBytes(grant), recipientKey, signature);
}

function openHolder(path, scope, policy) {
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA journal_mode=DELETE;
      PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS config (singleton INTEGER PRIMARY KEY CHECK(singleton=1), scope TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS replica (
        recipient TEXT NOT NULL, sender TEXT NOT NULL, id TEXT NOT NULL,
        fingerprint TEXT NOT NULL, expires INTEGER NOT NULL, wire BLOB NOT NULL,
        PRIMARY KEY(recipient,sender,id)
      ) STRICT;
    `);
    const scopeId = JSON.stringify([scope.network, scope.holder]);
    db.prepare("INSERT OR IGNORE INTO config VALUES (1, ?)").run(scopeId);
    if (db.prepare("SELECT scope FROM config").get().scope !== scopeId) throw Error("holder scope");
  } catch (error) {
    db.close();
    throw error;
  }

  const lookup = db.prepare("SELECT * FROM replica WHERE recipient=? AND sender=? AND id=?");
  const stats = recipient => recipient === undefined
    ? db.prepare("SELECT count(*) AS objects, coalesce(sum(length(wire)), 0) AS bytes FROM replica").get()
    : db.prepare("SELECT count(*) AS objects, coalesce(sum(length(wire)), 0) AS bytes FROM replica WHERE recipient=?").get(recipient);
  function authorize(operation, caller, grant, signature) {
    const recipientKey = scope.recipients.get(grant?.recipient);
    if (!recipientKey || !validGrant(grant, signature, recipientKey) ||
        grant.network !== scope.network || grant.holder !== scope.holder ||
        caller !== (operation === "put" ? grant.sender : grant.recipient)) throw Error("authorization");
    checkLive(operation, grant);
  }
  function now() {
    const time = policy.clock();
    if (!Number.isSafeInteger(time) || time < 0) throw Error("clock");
    return time;
  }
  function checkLive(operation, grant) {
    const time = now();
    if (time < grant.issued || time >= grant.expires) throw Error("expired or not yet valid");
    if (!policy.allow(operation, grant.recipient)) throw Error("consent");
  }
  function transaction(effect) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = effect();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  function put(caller, grant, signature, wire, beforeCommit = () => {}) {
    if (!Buffer.isBuffer(wire) || wire.length === 0 || wire.length > maxObjectBytes) throw Error("object size");
    authorize("put", caller, grant, signature);
    if (digest(wire) !== grant.digest) throw Error("object integrity");
    const grantHash = digest(grantBytes(grant));
    return transaction(() => {
      checkLive("put", grant);
      const row = lookup.get(grant.recipient, grant.sender, grant.id);
      if (row) {
        if (row.fingerprint !== grantHash || !Buffer.from(row.wire).equals(wire)) throw Error("replica conflict");
        return "already-stored";
      }
      for (const [used, limit] of [[stats(), policy.global], [stats(grant.recipient), policy.recipient]]) {
        if (used.objects + 1 > limit.objects || used.bytes + wire.length > limit.bytes) throw Error("quota");
      }
      db.prepare("INSERT INTO replica VALUES (?,?,?,?,?,?)").run(
        grant.recipient, grant.sender, grant.id, grantHash, grant.expires, wire,
      );
      beforeCommit(); // Fixture-only rollback and consent race injection.
      checkLive("put", grant);
      return "stored";
    });
  }
  function get(caller, grant, signature) {
    authorize("get", caller, grant, signature);
    const row = lookup.get(grant.recipient, grant.sender, grant.id);
    if (!row || row.fingerprint !== digest(grantBytes(grant))) throw Error("replica unavailable");
    const wire = Buffer.from(row.wire);
    if (digest(wire) !== grant.digest) throw Error("object integrity");
    checkLive("get", grant);
    return wire;
  }
  return {
    put, get, stats,
    purge: () => db.prepare("DELETE FROM replica WHERE expires<=?").run(now()).changes,
    close: () => db.close(),
  };
}

function fixture(t, overrides = {}) {
  const directory = mkdtempSync(join(tmpdir(), "synapse-p2-replica-"));
  const path = join(directory, "holder.sqlite");
  const network = "ab".repeat(32), holder = "12".repeat(32), sender = "34".repeat(32);
  const keys = generateKeyPairSync("ed25519"), other = generateKeyPairSync("ed25519");
  const recipient = fingerprint(keys.publicKey), otherRecipient = fingerprint(other.publicKey);
  const secret = randomBytes(32), nonce = randomBytes(12);
  const plaintext = Buffer.from("synthetic offline message");
  const cipher = createCipheriv("aes-256-gcm", secret, nonce);
  const wire = Buffer.concat([nonce, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  let clock = 1_000, consent = true;
  const scope = { network, holder, recipients: new Map([[recipient, keys.publicKey], [otherRecipient, other.publicKey]]) };
  const policy = {
    clock: () => clock, allow: () => consent,
    global: { objects: 8, bytes: 4_096 }, recipient: { objects: 4, bytes: 2_048 }, ...overrides,
  };
  const grant = { network, holder, sender, recipient, id: "56".repeat(16), digest: digest(wire), issued: clock, expires: 2_000 };
  const signature = (g = grant, key = keys.privateKey) => sign(null, grantBytes(g), key);
  let replica;
  t.after(() => {
    replica?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  replica = openHolder(path, scope, policy);
  return {
    path, scope, policy, grant, wire, plaintext, signature, otherRecipient, otherKey: other.privateKey,
    get replica() { return replica; },
    tick: time => { clock = time; },
    revoke: () => { consent = false; },
    reopen() { replica.close(); replica = undefined; replica = openHolder(path, scope, policy); },
    decrypt(bytes) {
      const decipher = createDecipheriv("aes-256-gcm", secret, bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(-16));
      return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]);
    },
    put(g = grant, s = signature(g), w = wire, beforeCommit) { return replica.put(g.sender, g, s, w, beforeCommit); },
    get(g = grant, s = signature(g)) { return replica.get(g.recipient, g, s); },
  };
}

test("sender absent during recovery: holder reopens and returns exactly the ciphertext", t => {
  const f = fixture(t);
  assert.equal(f.wire.length, 53);
  assert.ok(!f.wire.includes(f.plaintext));
  assert.equal(f.put(), "stored");
  f.reopen();
  const recovered = f.get();
  assert.deepEqual(recovered, f.wire);
  assert.deepEqual(f.decrypt(recovered), f.plaintext);
});

test("exact retries do not consume quota and a grant cannot silently extend retention", t => {
  const f = fixture(t, { recipient: { objects: 1, bytes: 53 } });
  f.put();
  f.reopen();
  assert.equal(f.put(), "already-stored");
  assert.deepEqual({ ...f.replica.stats() }, { objects: 1, bytes: 53 });
  assert.throws(() => f.put({ ...f.grant, expires: 3_000 }), /conflict/);
});

test("role, network, holder and signing-key mismatch are rejected", t => {
  const f = fixture(t);
  for (const key of ["network", "holder"]) assert.throws(() => f.put({ ...f.grant, [key]: "99".repeat(32) }), /authorization/);
  assert.throws(() => f.put(f.grant, f.signature(f.grant, f.otherKey)), /authorization/);
  assert.throws(() => f.replica.put(f.grant.recipient, f.grant, f.signature(), f.wire), /authorization/);
  f.put();
  assert.throws(() => f.replica.get(f.grant.sender, f.grant, f.signature()), /authorization/);
});

test("altered grant or ciphertext, oversized object and unknown replica fail closed", t => {
  const f = fixture(t);
  assert.throws(() => f.put({ ...f.grant, expires: 3_000 }, f.signature()), /authorization/);
  assert.throws(() => f.put(f.grant, f.signature(), Buffer.alloc(53)), /integrity/);
  assert.throws(() => f.put(f.grant, f.signature(), Buffer.alloc(1025)), /size/);
  assert.throws(() => f.get(), /unavailable/);
  assert.equal(f.replica.stats().objects, 0);
});

test("valid competing ciphertext under the same scoped ID cannot overwrite the replica", t => {
  const f = fixture(t);
  f.put();
  const different = Buffer.from(f.wire);
  different[0] ^= 1;
  const competing = { ...f.grant, digest: digest(different) };
  assert.throws(() => f.put(competing, f.signature(competing), different), /conflict/);
  assert.deepEqual(f.get(), f.wire);
});

test("recipient quotas and aggregate holder quotas reject without evicting live rows", t => {
  const f = fixture(t, { global: { objects: 8, bytes: 53 }, recipient: { objects: 1, bytes: 4_096 } });
  f.put();
  assert.throws(() => f.put({ ...f.grant, id: "99".repeat(16) }), /quota/);
  const another = { ...f.grant, recipient: f.otherRecipient };
  assert.throws(() => f.put(another, f.signature(another, f.otherKey)), /quota/);
  assert.deepEqual(f.get(), f.wire);
});

test("two database handles share quota across competing puts", async t => {
  const f = fixture(t, { global: { objects: 1, bytes: 1_024 } });
  const second = openHolder(f.path, f.scope, f.policy);
  const competing = { ...f.grant, id: "99".repeat(16) };
  try {
    const outcomes = await Promise.allSettled([
      Promise.resolve().then(() => f.put()),
      Promise.resolve().then(() => second.put(competing.sender, competing, f.signature(competing), f.wire)),
    ]);
    assert.equal(outcomes[0].value, "stored");
    assert.match(outcomes[1].reason.message, /quota/);
    assert.equal(second.stats().objects, 1);
  } finally {
    second.close();
  }
});

test("failed commit injection rolls back storage and quota", t => {
  const f = fixture(t, { global: { objects: 1, bytes: 53 } });
  assert.throws(() => f.put(f.grant, f.signature(), f.wire, () => { throw Error("injected failure"); }), /injected/);
  f.reopen();
  assert.equal(f.replica.stats().bytes, 0);
  assert.equal(f.put(), "stored");
});

test("expiry denies get and put before cleanup and frees quota on purge", t => {
  const f = fixture(t);
  f.put();
  f.tick(f.grant.expires - 1);
  assert.deepEqual(f.get(), f.wire);
  f.tick(f.grant.expires);
  assert.equal(f.replica.stats().objects, 1);
  assert.throws(() => f.get(), /expired/);
  assert.throws(() => f.put(), /expired/);
  assert.equal(f.replica.purge(), 1);
  assert.equal(f.replica.stats().bytes, 0);
  assert.throws(() => f.put(), /expired/);
});

test("holder-local withdrawal denies reads and rolls back a pending put", t => {
  const f = fixture(t);
  f.put();
  const g = { ...f.grant, id: "99".repeat(16) };
  assert.throws(() => f.put(g, f.signature(g), f.wire, f.revoke), /consent/);
  assert.equal(f.replica.stats().objects, 1);
  assert.throws(() => f.get(), /consent/);
});

test("storage corruption is detected before returning the object", t => {
  const f = fixture(t);
  f.put();
  const other = new DatabaseSync(f.path);
  try { other.prepare("UPDATE replica SET wire=?").run(Buffer.alloc(53)); }
  finally { other.close(); }
  assert.throws(() => f.get(), /integrity/);
});

test("reopening a database with the wrong holder scope fails", t => {
  const f = fixture(t);
  assert.throws(() => openHolder(f.path, { ...f.scope, holder: "99".repeat(32) }, f.policy), /holder scope/);
});
