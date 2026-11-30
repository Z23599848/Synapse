import test from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { existsSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { LIMITS, parseFrame } from "../../src/transport/session.mjs";

import { digest, fingerprint, grantBytes, maxObjectBytes, openHolder } from "./offline-replication-holder.mjs";

const token = (size, byte) => Buffer.alloc(size, byte).toString("base64url");

function fixture(t, overrides = {}) {
  const directory = mkdtempSync(join(tmpdir(), "synapse-p2-replica-"));
  const path = join(directory, "holder.sqlite");
  const network = token(32, 0xab), holder = token(32, 0x12), sender = token(32, 0x34);
  const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" }), other = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const recipient = fingerprint(keys.publicKey), otherRecipient = fingerprint(other.publicKey);
  const secret = randomBytes(32), nonce = randomBytes(12);
  const plaintext = Buffer.from("synthetic offline message");
  const cipher = createCipheriv("aes-256-gcm", secret, nonce);
  const wire = Buffer.concat([nonce, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  let clock = 1_000, consent = true;
  const scope = { network, holder, recipients: new Map([[recipient, keys.publicKey], [otherRecipient, other.publicKey]]) };
  const policy = {
    clock: () => clock, allow: () => consent, admit: () => true, withdrawn: () => false,
    global: { objects: 8, bytes: 4_096 }, recipient: { objects: 4, bytes: 2_048 }, ...overrides,
  };
  const grant = { network, holder, sender, recipient, id: token(16, 0x56), digest: digest(wire), issued: clock, expires: 2_000 };
  const signature = (g = grant, key = keys.privateKey) => sign("sha256", grantBytes(g), { key, dsaEncoding: "ieee-p1363" });
  let replica;
  t.after(() => {
    replica?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  replica = openHolder(path, scope, policy, { provision: true });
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
  for (const key of ["network", "holder"]) assert.throws(() => f.put({ ...f.grant, [key]: token(32, 0x99) }), /authorization/);
  assert.throws(() => f.put(f.grant, f.signature(f.grant, f.otherKey)), /authorization/);
  assert.throws(() => f.replica.put(f.grant.recipient, f.grant, f.signature(), f.wire), /authorization/);
  f.put();
  assert.throws(() => f.replica.get(f.grant.sender, f.grant, f.signature()), /authorization/);
});

test("altered grant or ciphertext, oversized object and unknown replica fail closed", t => {
  const f = fixture(t);
  assert.throws(() => f.put({ ...f.grant, expires: 3_000 }, f.signature()), /authorization/);
  assert.throws(() => f.put(f.grant, f.signature(), Buffer.alloc(53)), /integrity/);
  assert.throws(() => f.put(f.grant, f.signature(), Buffer.alloc(1537)), /size/);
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
  assert.throws(() => f.put({ ...f.grant, id: token(16, 0x99) }), /quota/);
  const another = { ...f.grant, recipient: f.otherRecipient };
  assert.throws(() => f.put(another, f.signature(another, f.otherKey)), /quota/);
  assert.deepEqual(f.get(), f.wire);
});

test("two database handles share quota across competing puts", async t => {
  const f = fixture(t, { global: { objects: 1, bytes: 1_024 } });
  const second = openHolder(f.path, f.scope, f.policy);
  const competing = { ...f.grant, id: token(16, 0x99) };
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
  const g = { ...f.grant, id: token(16, 0x99) };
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
  assert.throws(() => openHolder(f.path, { ...f.scope, holder: token(32, 0x99) }, f.policy), /holder scope/);
});

test("expiry observation survives a rollback and reopen; renewal needs a fresh grant after purge", t => {
  const f = fixture(t);
  f.put();
  f.tick(2_000);
  assert.throws(() => f.get(), /expired/);
  f.reopen();
  f.tick(1_999);
  assert.throws(() => f.get(), /clock rollback/);
  assert.throws(() => f.replica.purge(), /clock rollback/);
  f.tick(2_000);
  const renewed = { ...f.grant, issued: 2_000, expires: 3_000 };
  assert.throws(() => f.put(renewed), /conflict/);
  assert.equal(f.replica.purge(), 1);
  assert.equal(f.put(renewed), "stored");
  assert.throws(() => f.get(), /expired/);
  assert.deepEqual(f.get(renewed), f.wire);
});

test("sender admission, recipient withdrawal and final holder consent are separate", t => {
  let admittingSender = false, withdrawn = false, checks = 0;
  const f = fixture(t, {
    admit: operation => operation !== "put" || admittingSender,
    withdrawn: () => withdrawn,
    allow: operation => operation !== "get" || ++checks % 2 === 1,
  });
  assert.throws(() => f.put(), /caller admission/);
  admittingSender = true;
  f.put();
  withdrawn = true;
  assert.throws(() => f.get(), /recipient withdrawal/);
  assert.throws(() => f.put(), /recipient withdrawal/);
  withdrawn = false;
  assert.throws(() => f.get(), /consent/);
  assert.equal(checks, 2, "consent revoked at final release");
  assert.equal(f.replica.stats().objects, 1);
});

test("persisted length and expiry mismatches fail before returning bytes", t => {
  const f = fixture(t);
  f.put();
  const db = new DatabaseSync(f.path);
  try {
    db.prepare("UPDATE replica SET expires=?").run(f.grant.expires + 1);
    assert.throws(() => f.get(), /metadata or size/);
    db.prepare("UPDATE replica SET expires=?, wire=zeroblob(?)").run(f.grant.expires, maxObjectBytes + 1);
    assert.throws(() => f.get(), /metadata or size/);
  } finally {
    db.close();
  }
});

test("invalid quota policy fails closed and payload cap fits the modeled existing frame", t => {
  const f = fixture(t);
  for (const invalid of [undefined, { bytes: NaN, objects: 1 }, { bytes: 100, objects: -1 }]) {
    assert.throws(() => openHolder(f.path, f.scope, { ...f.policy, global: invalid }), /quota policy/);
  }
  const wire = Buffer.alloc(maxObjectBytes, 0x2a);
  const grant = { ...f.grant, id: token(16, 0x99), digest: digest(wire) };
  assert.equal(f.put(grant, f.signature(grant), wire), "stored");
  assert.deepEqual(f.get(grant), wire);
  const tooLarge = Buffer.alloc(maxObjectBytes + 1);
  const excessive = { ...grant, digest: digest(tooLarge) };
  assert.throws(() => f.put(excessive, f.signature(excessive), tooLarge), /object size/);

  const largestTime = Number.MAX_SAFE_INTEGER;
  const modeledGrant = { ...grant, issued: largestTime - 5_000, expires: largestTime };
  const payload = JSON.stringify({
    v: 0, type: "REPLICA_PUT", id: token(16, 0x12),
    body: { grant: modeledGrant, signature: f.signature(modeledGrant).toString("base64url"), wire: wire.toString("base64url") },
  });
  const session = token(16, 0x34), seq = largestTime;
  const frame = JSON.stringify({ v: 1, type: "DISCOVERY", session, seq, nonce: token(16, 0x56), payload });
  assert.equal(wire.toString("base64url").length, 2048);
  assert.ok(Buffer.byteLength(payload) <= 3000);
  assert.ok(Buffer.byteLength(frame) <= LIMITS.frame);
  assert.equal(parseFrame(frame, session, seq).payload, payload);
  t.diagnostic(`modeled sizes: raw ${wire.length}, base64url 2048, payload ${Buffer.byteLength(payload)}, frame ${Buffer.byteLength(frame)} bytes`);
});

const holderRunner = fileURLToPath(new URL("./offline-replication-holder-process.mjs", import.meta.url));

function processFixture(t) {
  const f = fixture(t);
  const path = f.path + ".process";
  const request = {
    path, network: f.scope.network, holderPin: f.scope.holder, recipient: f.grant.recipient,
    publicKey: f.scope.recipients.get(f.grant.recipient).export({ type: "spki", format: "pem" }),
    time: f.grant.issued, admission: true, consent: true, withdrawn: false,
    grant: f.grant, signature: f.signature().toString("base64url"),
  };
  return {
    grant: f.grant, wire: f.wire, path,
    invoke(operation, override = {}) {
      const params = {
        ...request, operation, caller: operation === "put" ? f.grant.sender : f.grant.recipient,
        ...(operation === "put" ? { wire: f.wire.toString("base64url") } : {}), ...override,
      };
      const child = spawnSync(process.execPath, [holderRunner], {
        input: JSON.stringify(params), encoding: "utf8", timeout: 10_000, maxBuffer: 32_768,
      });
      assert.ifError(child.error);
      assert.equal(child.status, 0, child.stderr);
      return JSON.parse(child.stdout);
    },
  };
}

test("fresh holder processes recover ciphertext and retain rejected expiry across clock rollback", t => {
  const f = processFixture(t);
  assert.equal(f.invoke("provision").value, "provisioned");
  assert.equal(f.invoke("put").value, "stored");
  const recovered = f.invoke("get", { time: f.grant.expires - 1 });
  assert.equal(recovered.ok, true);
  assert.deepEqual(Buffer.from(recovered.value, "base64url"), f.wire);
  assert.match(f.invoke("get", { time: f.grant.expires }).error, /expired/);
  assert.match(f.invoke("get", { time: f.grant.expires - 1 }).error, /clock rollback/);
});

test("ordinary reopen cannot provision a missing or unscoped holder store", t => {
  const f = processFixture(t);
  assert.match(f.invoke("get").error, /database missing/);
  assert.equal(existsSync(f.path), false);
  assert.equal(f.invoke("provision").value, "provisioned");
  assert.equal(f.invoke("put").value, "stored");
  assert.match(f.invoke("provision").error, /EEXIST/);
  assert.match(f.invoke("get", { holderPin: token(32, 0x99) }).error, /holder scope/);
  renameSync(f.path, f.path + ".abandoned");
  assert.match(f.invoke("get").error, /database missing/);
  assert.equal(existsSync(f.path), false);
});

test("observed withdrawal is re-injected by each process; an unaware holder cannot enforce it", t => {
  const f = processFixture(t);
  assert.equal(f.invoke("provision").value, "provisioned");
  assert.equal(f.invoke("put").value, "stored");
  assert.match(f.invoke("get", { withdrawn: true }).error, /recipient withdrawal/);
  assert.match(f.invoke("get", { consent: false }).error, /consent/);
  assert.match(f.invoke("get", { caller: f.grant.sender }).error, /authorization/);
  assert.equal(f.invoke("get", { withdrawn: false }).value, f.wire.toString("base64url"));
});
