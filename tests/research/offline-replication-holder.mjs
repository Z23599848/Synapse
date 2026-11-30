import { createHash, verify } from "node:crypto";
import { closeSync, openSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

// Isolated reference: synthetic peer pins, one local policy, no transport.
const domain = "synapse/research/p2-05/replica-grant/v1";
const fields = ["network", "holder", "sender", "recipient", "id", "digest", "issued", "expires"];
const canonicalBytes = (value, length) => {
  if (typeof value !== "string" || value.length !== Math.ceil(length * 4 / 3)) return false;
  const bytes = Buffer.from(value, "base64url");
  return bytes.length === length && bytes.toString("base64url") === value;
};
const maxLifetimeMs = 5_000;
export const maxObjectBytes = 1_536;
export const fingerprint = key => digest(key.export({ type: "spki", format: "der" }));
export const digest = bytes => createHash("sha256").update(bytes).digest("base64url");
export const grantBytes = grant => Buffer.from(JSON.stringify([domain, "put/get", ...fields.map(k => grant[k])]));

function validGrant(grant, signature, recipientKey) {
  return grant && Object.keys(grant).length === fields.length &&
    fields.every(key => Object.hasOwn(grant, key)) &&
    ["network", "holder", "sender", "recipient", "digest"].every(key =>
      canonicalBytes(grant[key], 32)) &&
    canonicalBytes(grant.id, 16) &&
    Number.isSafeInteger(grant.issued) && Number.isSafeInteger(grant.expires) &&
    grant.issued >= 0 && grant.expires > grant.issued &&
    grant.expires - grant.issued <= maxLifetimeMs &&
    Buffer.isBuffer(signature) && signature.length === 64 &&
    verify("sha256", grantBytes(grant), { key: recipientKey, dsaEncoding: "ieee-p1363" }, signature);
}

export function openHolder(path, scope, policy, { provision = false } = {}) {
  const quota = limit => {
    if (![limit?.objects, limit?.bytes].every(n => Number.isSafeInteger(n) && n >= 0)) throw Error("quota policy");
    return { objects: limit.objects, bytes: limit.bytes };
  };
  const limits = { global: quota(policy.global), recipient: quota(policy.recipient) };
  if (![policy.clock, policy.allow, policy.admit, policy.withdrawn].every(fn => typeof fn === "function")) {
    throw Error("holder policy");
  }
  if (!canonicalBytes(scope.network, 32) || !canonicalBytes(scope.holder, 32) ||
      !(scope.recipients instanceof Map)) throw Error("holder scope");
  // Provision only in a trusted fixture directory. An ordinary reopen never
  // recreates schema or a missing high-water mark.
  if (provision) closeSync(openSync(path, "wx"));
  else if (!statSync(path, { throwIfNoEntry: false })?.isFile()) throw Error("holder database missing");
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;");
    const scopeId = JSON.stringify([scope.network, scope.holder]);
    if (provision) {
      db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE config (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1), scope TEXT NOT NULL,
        high INTEGER NOT NULL CHECK(high>=0)
      ) STRICT;
      CREATE TABLE replica (
        recipient TEXT NOT NULL, sender TEXT NOT NULL, id TEXT NOT NULL,
        fingerprint TEXT NOT NULL, expires INTEGER NOT NULL, wire BLOB NOT NULL,
        PRIMARY KEY(recipient,sender,id)
      ) STRICT;
      `);
      db.prepare("INSERT INTO config VALUES (1, ?, 0)").run(scopeId);
      db.exec("COMMIT");
    }
    const config = db.prepare("SELECT scope, CAST(high AS TEXT) AS high FROM config WHERE singleton=1").get();
    if (config?.scope !== scopeId || !/^\d+$/.test(config.high) || !Number.isSafeInteger(Number(config.high))) {
      throw Error("holder scope or clock state");
    }
    db.prepare("SELECT recipient,sender,id,fingerprint,expires,wire FROM replica LIMIT 0");
  } catch (error) {
    db.close();
    throw error;
  }

  const lookup = db.prepare(`
    SELECT CASE WHEN length(fingerprint)=43 THEN fingerprint END AS fingerprint,
           CAST(expires AS TEXT) AS expiryText,
           CASE WHEN length(wire) BETWEEN 1 AND ? THEN wire END AS wire
    FROM replica WHERE recipient=? AND sender=? AND id=?
  `);
  const storedRow = grant => lookup.get(maxObjectBytes, grant.recipient, grant.sender, grant.id);
  const readHigh = db.prepare("SELECT high FROM config WHERE singleton=1");
  readHigh.setReadBigInts(true);
  const writeHigh = db.prepare("UPDATE config SET high=? WHERE singleton=1");
  const stats = recipient => recipient === undefined
    ? db.prepare("SELECT count(*) AS objects, coalesce(sum(length(wire)), 0) AS bytes FROM replica").get()
    : db.prepare("SELECT count(*) AS objects, coalesce(sum(length(wire)), 0) AS bytes FROM replica WHERE recipient=?").get(recipient);
  function authorize(operation, caller, grant, signature) {
    const recipientKey = scope.recipients.get(grant?.recipient);
    if (!recipientKey || fingerprint(recipientKey) !== grant.recipient || !validGrant(grant, signature, recipientKey) ||
        grant.network !== scope.network || grant.holder !== scope.holder ||
        caller !== (operation === "put" ? grant.sender : grant.recipient)) throw Error("authorization");
    return observeTime();
  }
  function now() {
    const time = policy.clock();
    if (!Number.isSafeInteger(time) || time < 0) throw Error("clock");
    return time;
  }
  function observeTime() {
    const time = now();
    return transaction(() => {
      const prior = readHigh.get()?.high;
      if (typeof prior !== "bigint" || prior < 0n || BigInt(time) < prior) throw Error("clock rollback or invalid state");
      writeHigh.run(time);
      return time;
    });
  }
  function checkLive(operation, caller, grant, time) {
    if (readHigh.get()?.high !== BigInt(time)) throw Error("clock changed");
    if (time < grant.issued || time >= grant.expires) throw Error("expired or not yet valid");
    if (policy.admit(operation, caller) !== true) throw Error("caller admission");
    if (policy.withdrawn(grant.recipient, grant) !== false) throw Error("recipient withdrawal");
    if (policy.allow(operation, grant.recipient) !== true) throw Error("consent");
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
    const time = authorize("put", caller, grant, signature);
    if (digest(wire) !== grant.digest) throw Error("object integrity");
    const grantHash = digest(grantBytes(grant));
    return transaction(() => {
      checkLive("put", caller, grant, time);
      const row = storedRow(grant);
      if (row) {
        if (row.fingerprint !== grantHash) throw Error("replica conflict");
        if (row.expiryText !== String(grant.expires) || !row.wire || !Buffer.from(row.wire).equals(wire)) {
          throw Error("stored replica integrity");
        }
        return "already-stored";
      }
      for (const [used, limit] of [[stats(), limits.global], [stats(grant.recipient), limits.recipient]]) {
        if (used.objects + 1 > limit.objects || used.bytes + wire.length > limit.bytes) throw Error("quota");
      }
      db.prepare("INSERT INTO replica VALUES (?,?,?,?,?,?)").run(
        grant.recipient, grant.sender, grant.id, grantHash, grant.expires, wire,
      );
      beforeCommit(); // Fixture-only rollback and consent race injection.
      checkLive("put", caller, grant, time);
      return "stored";
    });
  }
  function get(caller, grant, signature) {
    const time = authorize("get", caller, grant, signature);
    return transaction(() => {
      checkLive("get", caller, grant, time);
      const row = storedRow(grant);
      if (!row || row.fingerprint !== digest(grantBytes(grant))) throw Error("replica unavailable");
      if (row.expiryText !== String(grant.expires) || !row.wire) throw Error("stored replica metadata or size");
      const wire = Buffer.from(row.wire);
      if (digest(wire) !== grant.digest) throw Error("object integrity");
      checkLive("get", caller, grant, time);
      return wire;
    });
  }
  return {
    put, get, stats,
    purge() {
      const time = observeTime();
      return transaction(() => {
        if (readHigh.get()?.high !== BigInt(time)) throw Error("clock changed");
        return db.prepare("DELETE FROM replica WHERE expires<=?").run(time).changes;
      });
    },
    close: () => db.close(),
  };
}
