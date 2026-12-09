import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign, verify } from "node:crypto";
import { closeSync, mkdtempSync, openSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { digest, fingerprint, grantBytes, openHolder } from "./offline-replication-holder.mjs";

// Isolated policy option. Neither holder behavior nor a wire contract is changed.
const domain = "synapse/research/p2-05/withdrawal-snapshot/v1";
const maxSnapshotBytes = 512;
const maxFreshnessMs = 5_000;
const timeValue = value => Number.isSafeInteger(value) && value >= 0;
const signOptions = key => ({ key, dsaEncoding: "ieee-p1363" });

function openLedger(path, scope, recipientKey, clock, { provision = false } = {}) {
  assert.equal(scope[2], fingerprint(recipientKey), "recipient pin");
  if (provision) closeSync(openSync(path, "wx"));
  else if (!statSync(path, { throwIfNoEntry: false })?.isFile()) throw Error("withdrawal store missing");
  const db = new DatabaseSync(path);
  const scopeId = JSON.stringify(scope);
  try {
    db.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;");
    if (provision) {
      db.exec("BEGIN IMMEDIATE; CREATE TABLE ledger (singleton INTEGER PRIMARY KEY CHECK(singleton=1), scope TEXT NOT NULL, high INTEGER NOT NULL, seq INTEGER NOT NULL, snapshot TEXT) STRICT;");
      db.prepare("INSERT INTO ledger VALUES(1,?,0,0,NULL)").run(scopeId);
      db.exec("COMMIT");
    }
    const scopeRow = db.prepare("SELECT scope FROM ledger WHERE singleton=1").get();
    if (scopeRow?.scope !== scopeId) throw Error("withdrawal scope");
  } catch (error) {
    db.close();
    throw error;
  }
  function transact(effect) {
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
  const readHigh = () => Number(db.prepare("SELECT CAST(high AS TEXT) AS high FROM ledger WHERE singleton=1").get()?.high);
  function observeTime() {
    const time = clock();
    return transact(() => {
      const high = readHigh();
      if (!timeValue(time) || !timeValue(high) || time < high) throw Error("withdrawal clock rollback or invalid state");
      db.prepare("UPDATE ledger SET high=? WHERE singleton=1").run(time);
      return time;
    });
  }
  function decode(wire) {
    if (typeof wire !== "string" || Buffer.byteLength(wire) > maxSnapshotBytes) throw Error("snapshot size");
    let envelope;
    try { envelope = JSON.parse(wire); } catch { throw Error("snapshot encoding"); }
    if (!Array.isArray(envelope) || envelope.length !== 2 || !Array.isArray(envelope[0]) ||
        envelope[0].length !== 8 || typeof envelope[1] !== "string" || JSON.stringify(envelope) !== wire) {
      throw Error("snapshot encoding");
    }
    const [body, encodedSig] = envelope;
    const [kind, network, holder, recipient, seq, issued, expires, through] = body;
    if (kind !== domain || network !== scope[0] || holder !== scope[1] || recipient !== scope[2]) {
      throw Error("snapshot pin");
    }
    if (!timeValue(seq) || seq === 0 || !timeValue(issued) || !timeValue(expires) ||
        expires <= issued || expires - issued > maxFreshnessMs ||
        (through !== null && (!timeValue(through) || through > issued))) throw Error("snapshot bounds");
    const sig = Buffer.from(encodedSig, "base64url");
    if (sig.length !== 64 || sig.toString("base64url") !== encodedSig ||
        !verify("sha256", Buffer.from(JSON.stringify(body)), signOptions(recipientKey), sig)) {
      throw Error("snapshot signature");
    }
    return { signedBody: JSON.stringify(body), seq, issued, expires, through };
  }
  function stored() {
    const row = db.prepare(`
      SELECT CAST(seq AS TEXT) AS sequence, snapshot IS NOT NULL AS present,
             CASE WHEN length(CAST(snapshot AS BLOB)) <= ? THEN snapshot END AS wire
      FROM ledger WHERE singleton=1
    `).get(maxSnapshotBytes);
    if (!row) throw Error("withdrawal state missing");
    const snapshot = row.present ? decode(row.wire) : null;
    if (row.sequence !== String(snapshot?.seq ?? 0)) throw Error("snapshot state corrupt");
    return snapshot;
  }
  function checkFresh(snapshot, time) {
    if (!snapshot) throw Error("snapshot missing");
    if (time < snapshot.issued || time >= snapshot.expires) throw Error("snapshot stale or future");
  }
  return {
    install(wire) {
      const candidate = decode(wire);
      const current = observeTime();
      checkFresh(candidate, current);
      return transact(() => {
        if (readHigh() !== current) throw Error("withdrawal clock changed");
        const old = stored();
        if (old) {
          if (candidate.signedBody === old.signedBody) return "unchanged";
          if (candidate.seq <= old.seq || candidate.issued < old.issued ||
              (old.through !== null && (candidate.through === null || candidate.through < old.through))) {
            throw Error("snapshot rollback or conflict");
          }
        }
        db.prepare("UPDATE ledger SET snapshot=?,seq=? WHERE singleton=1").run(wire, candidate.seq);
        return "installed";
      });
    },
    allowsIssuedAt(issued) {
      const current = observeTime();
      if (!timeValue(issued) || issued > current) throw Error("grant issue time");
      return transact(() => {
        if (readHigh() !== current) throw Error("withdrawal clock changed");
        const snapshot = stored();
        checkFresh(snapshot, current);
        return snapshot.through === null || issued > snapshot.through;
      });
    },
    close: () => db.close(),
  };
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "synapse-p2-withdrawal-"));
  const path = join(dir, "policy.sqlite");
  const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const wrong = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const scope = [Buffer.alloc(32, 1).toString("base64url"), Buffer.alloc(32, 2).toString("base64url"), fingerprint(keys.publicKey)];
  let now = 1_100;
  let ledger;
  t.after(() => { ledger?.close(); rmSync(dir, { recursive: true, force: true }); });
  ledger = openLedger(path, scope, keys.publicKey, () => now, { provision: true });
  return {
    path, scope, recipientKey: keys.publicKey, get ledger() { return ledger; },
    signGrant: grant => sign("sha256", grantBytes(grant), signOptions(keys.privateKey)),
    tick: time => { now = time; },
    reopen() {
      ledger.close();
      ledger = undefined;
      ledger = openLedger(path, scope, keys.publicKey, () => now);
    },
    snapshot({ seq = 1, issued = 1_000, expires = 2_000, through = null, pins = scope, otherKey = false } = {}) {
      const body = [domain, ...pins, seq, issued, expires, through];
      const sig = sign("sha256", Buffer.from(JSON.stringify(body)), signOptions(otherKey ? wrong.privateKey : keys.privateKey));
      return JSON.stringify([body, sig.toString("base64url")]);
    },
  };
}

test("no snapshot denies access; bounded fresh empty state enables it", t => {
  const f = fixture(t);
  assert.throws(() => f.ledger.allowsIssuedAt(1_000), /missing/);
  assert.equal(f.ledger.install(f.snapshot()), "installed");
  assert.equal(f.ledger.install(f.snapshot({ seq: 2 })), "installed");
  assert.equal(f.ledger.allowsIssuedAt(1_000), true);
  assert.throws(() => f.ledger.install(f.snapshot({ seq: 3, expires: 6_001 })), /bounds/);
});

test("persisted cutoff survives reopen, including its equality boundary", t => {
  const f = fixture(t);
  const notification = f.snapshot({ seq: 2, through: 950 });
  f.ledger.install(notification);
  f.reopen();
  assert.equal(f.ledger.install(notification), "unchanged");
  assert.equal(f.ledger.allowsIssuedAt(949), false);
  assert.equal(f.ledger.allowsIssuedAt(950), false);
  assert.equal(f.ledger.allowsIssuedAt(951), true);
});

test("old snapshots, sequence conflicts and reduced cutoffs remain denied", t => {
  const f = fixture(t);
  f.ledger.install(f.snapshot({ seq: 2, through: 950 }));
  for (const details of [{ seq: 1 }, { seq: 2, through: 960 }, { seq: 3 }, { seq: 3, through: 949 }]) {
    assert.throws(() => f.ledger.install(f.snapshot(details)), /rollback or conflict/);
  }
  assert.equal(f.ledger.allowsIssuedAt(950), false);
});

test("wrong holder, wrong signer and oversized snapshots fail closed", t => {
  const f = fixture(t);
  assert.throws(() => f.ledger.install(f.snapshot({ pins: [f.scope[0], f.scope[0], f.scope[2]] })), /pin/);
  assert.throws(() => f.ledger.install(f.snapshot({ otherKey: true })), /signature/);
  assert.throws(() => f.ledger.install(" ".repeat(513)), /size/);
  assert.throws(() => f.ledger.allowsIssuedAt(1_000), /missing/);
});

test("freshness denies at exact expiry and cannot be restored by clock rollback", t => {
  const f = fixture(t);
  f.ledger.install(f.snapshot({ through: 950 }));
  f.tick(1_999);
  assert.equal(f.ledger.allowsIssuedAt(1_000), true);
  f.tick(2_000);
  assert.throws(() => f.ledger.allowsIssuedAt(1_000), /stale/);
  f.reopen();
  f.tick(1_999);
  assert.throws(() => f.ledger.allowsIssuedAt(1_000), /clock rollback/);
  f.tick(2_000);
  assert.equal(f.ledger.install(f.snapshot({ seq: 2, issued: 2_000, expires: 3_000, through: 950 })), "installed");
  assert.equal(f.ledger.allowsIssuedAt(950), false);
  assert.equal(f.ledger.allowsIssuedAt(1_000), true);
});

test("unseen withdrawal is possible while held state is fresh; corrupt state cannot be silently replaced", t => {
  const f = fixture(t);
  const original = f.snapshot();
  f.ledger.install(original);
  const undelivered = f.snapshot({ seq: 2, issued: 1_100, through: 1_000 });
  assert.equal(f.ledger.allowsIssuedAt(1_000), true);
  f.ledger.install(undelivered);
  assert.equal(f.ledger.allowsIssuedAt(1_000), false);
  const db = new DatabaseSync(f.path);
  try { db.exec("UPDATE ledger SET snapshot = 'invalid'"); } finally { db.close(); }
  f.reopen();
  assert.throws(() => f.ledger.allowsIssuedAt(1_000), /encoding/);
  assert.throws(() => f.ledger.install(f.snapshot({ seq: 3, through: 1_000 })), /encoding/);
  const replaced = new DatabaseSync(f.path);
  try { replaced.prepare("UPDATE ledger SET snapshot=?").run(original); } finally { replaced.close(); }
  assert.throws(() => f.ledger.allowsIssuedAt(1_000), /state corrupt/);
});

test("valid re-signing of the same body is idempotent; a bad signature never is", t => {
  const f = fixture(t);
  const first = f.snapshot({ through: 950 });
  const resigned = f.snapshot({ through: 950 });
  assert.notEqual(resigned, first);
  assert.equal(f.ledger.install(first), "installed");
  assert.equal(f.ledger.install(resigned), "unchanged");
  assert.throws(() => f.ledger.install(f.snapshot({ through: 950, otherKey: true })), /signature/);
  assert.throws(() => f.ledger.install(f.snapshot({ through: 951 })), /rollback or conflict/);
  assert.equal(f.ledger.allowsIssuedAt(950), false);
});

function policyHarness(t, mode) {
  const f = fixture(t);
  const [network, holderPin, recipient] = f.scope;
  const dir = mkdtempSync(join(tmpdir(), "synapse-p2-policy-holder-"));
  const wire = Buffer.from("synthetic encrypted fixture bytes");
  const sender = Buffer.alloc(32, 4).toString("base64url");
  const grant = {
    network, holder: holderPin, sender, recipient, id: Buffer.alloc(16, 5).toString("base64url"),
    digest: digest(wire), issued: 1_000, expires: 3_000,
  };
  const signature = f.signGrant(grant);
  const decisions = [];
  let time = 1_100, localWithdrawal = false, admissionCheck = () => {};
  const holder = openHolder(join(dir, "replica.sqlite"), {
    network, holder: holderPin, recipients: new Map([[recipient, f.recipientKey]]),
  }, {
    clock: () => time, admit: operation => { admissionCheck(operation); return true; }, allow: () => true,
    withdrawn: (_recipient, activeGrant) => {
      try {
        const denied = mode === "snapshot" ? !f.ledger.allowsIssuedAt(activeGrant.issued) : localWithdrawal;
        decisions.push(denied ? "known-withdrawal" : "allowed");
        return denied;
      } catch {
        decisions.push("policy-unavailable");
        return true;
      }
    },
    global: { objects: 1, bytes: 256 }, recipient: { objects: 1, bytes: 256 },
  }, { provision: true });
  t.after(() => { holder.close(); rmSync(dir, { recursive: true, force: true }); });
  function publicResult(effect) {
    try { return { ok: true, value: effect() }; } catch { return { ok: false, status: "unavailable" }; }
  }
  return {
    f, wire, holder, decisions,
    setTime(value) { time = value; f.tick(value); },
    localWithdrawal: () => { localWithdrawal = true; },
    beforeCheck(fn) { admissionCheck = fn; },
    put: beforeCommit => publicResult(() => holder.put(sender, grant, signature, wire, beforeCommit)),
    get: (asSender = false) => publicResult(() => holder.get(asSender ? sender : recipient, grant, signature)),
  };
}

test("both local policy modes read live bytes; only snapshot mode requires current signed state", t => {
  const control = policyHarness(t, "control");
  const candidate = policyHarness(t, "snapshot");
  assert.equal(control.put().ok, true);
  assert.deepEqual(candidate.put(), { ok: false, status: "unavailable" });
  assert.equal(candidate.decisions.at(-1), "policy-unavailable");
  candidate.f.ledger.install(candidate.f.snapshot());
  assert.equal(candidate.put().ok, true);
  assert.deepEqual(candidate.get().value, candidate.wire);
  control.setTime(2_000);
  candidate.setTime(2_000);
  assert.deepEqual(control.get().value, control.wire);
  assert.deepEqual(candidate.get(), { ok: false, status: "unavailable" });
  assert.equal(candidate.decisions.at(-1), "policy-unavailable");
  const policyChecks = candidate.decisions.length;
  assert.deepEqual(candidate.get(true), { ok: false, status: "unavailable" });
  assert.equal(candidate.decisions.length, policyChecks, "wrong role never queries policy");
});

test("candidate checks snapshot freshness at commit and withdrawal again before byte release", t => {
  const committing = policyHarness(t, "snapshot");
  committing.f.ledger.install(committing.f.snapshot());
  assert.deepEqual(committing.put(() => committing.setTime(2_000)), { ok: false, status: "unavailable" });
  assert.equal(committing.holder.stats().objects, 0);
  assert.equal(committing.decisions.at(-1), "policy-unavailable");

  const releasing = policyHarness(t, "snapshot");
  releasing.f.ledger.install(releasing.f.snapshot());
  assert.equal(releasing.put().ok, true);
  const withdrawal = releasing.f.snapshot({ seq: 2, issued: 1_100, through: 1_000 });
  let checks = 0;
  releasing.beforeCheck(operation => {
    if (operation === "get" && ++checks === 2) releasing.f.ledger.install(withdrawal);
  });
  assert.deepEqual(releasing.get(), { ok: false, status: "unavailable" });
  assert.deepEqual(releasing.decisions.slice(-2), ["allowed", "known-withdrawal"]);
  assert.equal(releasing.holder.stats().objects, 1);

  const expiring = policyHarness(t, "snapshot");
  expiring.f.ledger.install(expiring.f.snapshot());
  assert.equal(expiring.put().ok, true);
  let expiryChecks = 0;
  expiring.beforeCheck(operation => {
    if (operation === "get" && ++expiryChecks === 2) expiring.setTime(2_000);
  });
  assert.deepEqual(expiring.get(), { ok: false, status: "unavailable" });
  assert.deepEqual(expiring.decisions.slice(-2), ["allowed", "policy-unavailable"]);
});

test("clock skew at snapshot issuance and local withdrawal in the control are explicit", t => {
  const candidate = policyHarness(t, "snapshot");
  // Issuer clock is 100 ms ahead. Holder cannot use the issued state yet.
  const ahead = candidate.f.snapshot({ issued: 1_200, expires: 2_200 });
  assert.throws(() => candidate.f.ledger.install(ahead), /future/);
  candidate.setTime(1_200);
  assert.equal(candidate.f.ledger.install(ahead), "installed");
  assert.equal(candidate.put().ok, true);

  const control = policyHarness(t, "control");
  assert.equal(control.put().ok, true);
  let checks = 0;
  control.beforeCheck(operation => {
    if (operation === "get" && ++checks === 2) control.localWithdrawal();
  });
  assert.deepEqual(control.get(), { ok: false, status: "unavailable" });
  assert.deepEqual(control.decisions.slice(-2), ["allowed", "known-withdrawal"]);
});

test("maximum-width snapshot has a measured cap and a separate provisioning budget", t => {
  const f = fixture(t);
  const expires = Number.MAX_SAFE_INTEGER;
  const wire = f.snapshot({ seq: expires, issued: expires - 5_000, expires, through: expires - 5_000 });
  const bytes = Buffer.byteLength(wire);
  assert.ok(bytes <= maxSnapshotBytes);
  assert.equal(JSON.parse(wire)[1].length, 86);
  t.diagnostic(`snapshot ${bytes} bytes (standalone cap ${maxSnapshotBytes}); not bundled into replica frame`);
});
