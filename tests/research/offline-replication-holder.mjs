import { createHash, verify } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

// Isolated reference: synthetic peer pins, one local policy, no transport.
const domain = "synapse/research/p2-05/replica-grant/v1";
const fields = ["network", "holder", "sender", "recipient", "id", "digest", "issued", "expires"];
const pin = /^[0-9a-f]{64}$/;
const objectId = /^[0-9a-f]{32}$/;
const maxLifetimeMs = 5_000;
const maxObjectBytes = 1_536;
export const fingerprint = key => digest(key.export({ type: "spki", format: "der" }));
export const digest = bytes => createHash("sha256").update(bytes).digest("hex");
export const grantBytes = grant => Buffer.from(JSON.stringify([domain, "put/get", ...fields.map(k => grant[k])]));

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
    verify("sha256", grantBytes(grant), { key: recipientKey, dsaEncoding: "ieee-p1363" }, signature);
}

export function openHolder(path, scope, policy) {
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
    if (!recipientKey || fingerprint(recipientKey) !== grant.recipient || !validGrant(grant, signature, recipientKey) ||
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
