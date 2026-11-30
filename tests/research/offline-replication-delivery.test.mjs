import test from "node:test";
import assert from "node:assert/strict";
import { createHash, KeyObject, sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digest, fingerprint, grantBytes, openHolder } from "./offline-replication-holder.mjs";

// The pinned P2-04b file only uses built-in imports. Evaluate its unchanged
// source with fixture exports appended, and run its registered baseline tests
// in this suite too. Stop explicitly if the upstream fixture changes.
const parent = readFileSync(new URL("./persistent-delivery-reference.test.mjs", import.meta.url), "utf8")
  .replaceAll("\r\n", "\n");
const blob = createHash("sha1").update(`blob ${Buffer.byteLength(parent)}\0`).update(parent).digest("hex");
assert.equal(blob, "c35a60ff3add20923a94097485779ddf9f363b75", "reconcile P2-04b fixture changes before running");
const adapter = "\nexport { endpointFixture, idOf, pt, B, L, v2, row, count };\n";
const { endpointFixture, idOf, pt, B, L, v2, row, count } = await import(
  "data:text/javascript;base64," + Buffer.from(parent + adapter).toString("base64")
);

const toHex = base64url => Buffer.from(base64url, "base64url").toString("hex");

async function offlineFixture(t, plaintext = pt) {
  const endpoints = endpointFixture(t);
  const wire = await endpoints.queue(plaintext);
  const id = idOf(wire);
  const bytes = Buffer.from(endpoints.attempt(id), "utf8");
  const header = JSON.parse(wire).body;
  const key = KeyObject.from(B.k.publicKey);
  const grant = {
    network: toHex(header.network), holder: "12".repeat(32),
    sender: toHex(header.sender), recipient: toHex(header.recipient),
    id: toHex(id), digest: digest(bytes),
    issued: endpoints.state.time, expires: Math.min(header.expires, endpoints.state.time + 1_000),
  };
  assert.equal(grant.recipient, fingerprint(key));
  const signature = Buffer.from(await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" }, B.k.privateKey, grantBytes(grant),
  ));
  const directory = mkdtempSync(join(tmpdir(), "synapse-p2-recovery-"));
  const path = join(directory, "holder.sqlite");
  const scope = { network: grant.network, holder: grant.holder, recipients: new Map([[grant.recipient, key]]) };
  const policy = {
    clock: () => endpoints.state.time, allow: () => true,
    global: { objects: 1, bytes: 1_536 }, recipient: { objects: 1, bytes: 1_536 },
  };
  let holder;
  t.after(() => {
    holder?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  holder = openHolder(path, scope, policy);
  const status = holder.put(grant.sender, grant, signature, bytes);
  holder.close();
  holder = undefined;
  holder = openHolder(path, scope, policy);
  return {
    endpoints, id, bytes, header, grant, status,
    recover: () => holder.get(grant.recipient, grant, signature),
  };
}

const asWire = bytes => bytes.toString("utf8");

test("holder reopen recovers the exact signed HPKE wire; only the recipient receipt advances delivery", async t => {
  const f = await offlineFixture(t, Buffer.alloc(512, 77));
  const { endpoints: e } = f;
  assert.equal(f.status, "stored");
  assert.equal(row(e.sd, f.id).state, "sent-unconfirmed");
  assert.equal(count(e.rd), 0);
  await assert.rejects(e.acknowledge(f.status), SyntaxError);
  const recovered = f.recover();
  assert.deepEqual(recovered, f.bytes);
  assert.equal(row(e.sd, f.id).state, "sent-unconfirmed");
  const first = await e.receive(asWire(recovered), { afterCommit: () => assert.equal(count(e.rd), 1) });
  assert.deepEqual(first.plaintext, Buffer.alloc(512, 77));
  assert.equal(row(e.sd, f.id).state, "sent-unconfirmed");
  assert.equal(JSON.parse(first.ack).body.digest, row(e.sd, f.id).digest);
  assert.notEqual(JSON.parse(first.ack).body.digest, Buffer.from(f.grant.digest, "hex").toString("base64url"));
  e.reopen();
  const duplicate = await e.receive(asWire(f.recover()));
  assert.equal(duplicate.plaintext, null);
  assert.equal(count(e.rd), 1);
  assert.equal(JSON.parse(duplicate.ack).body.accepted, JSON.parse(first.ack).body.accepted);
  assert.equal(await e.acknowledge(duplicate.ack), "acknowledged");
  t.diagnostic(`512-byte plaintext produced a ${recovered.length}-byte signed object`);
});

test("replica expiry can block retrieval while the original envelope remains acceptable", async t => {
  const f = await offlineFixture(t);
  f.endpoints.state.time = f.grant.expires;
  assert.ok(f.endpoints.state.time < f.header.expires);
  assert.throws(() => f.recover(), /expired/);
  assert.equal(count(f.endpoints.rd), 0);
  assert.equal(row(f.endpoints.sd, f.id).state, "sent-unconfirmed");
  assert.deepEqual((await f.endpoints.receive(asWire(f.bytes))).plaintext, pt);
});

test("holder retrieval cannot bypass recipient key rotation or generate delivery", async t => {
  const f = await offlineFixture(t);
  f.endpoints.state.current = v2;
  f.endpoints.state.key = L;
  const recovered = asWire(f.recover());
  assert.equal(recovered, asWire(f.bytes));
  await assert.rejects(f.endpoints.receive(recovered), /current key required/);
  assert.equal(count(f.endpoints.rd), 0);
  assert.equal(row(f.endpoints.sd, f.id).state, "sent-unconfirmed");
});
