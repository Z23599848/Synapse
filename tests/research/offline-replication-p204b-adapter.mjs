// Research adapter: runs the pinned P2-04b fixture after IndexedDB recovery.
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { Buffer } from "node:buffer";

const parent = readFileSync(new URL("./persistent-delivery-reference.test.mjs", import.meta.url), "utf8")
  .replaceAll("\r\n", "\n");
const blob = createHash("sha1").update("blob " + Buffer.byteLength(parent) + "\0").update(parent).digest("hex");
assert.equal(blob, "c35a60ff3add20923a94097485779ddf9f363b75", "reconcile P2-04b fixture changes before running");
const executable = parent.split("\n").filter(line => !line.startsWith("test(")).join("\n");
const adapter = "\nexport { endpointFixture, idOf, row, count, B };\n";
const p204b = await import("data:text/javascript;base64," + Buffer.from(executable + adapter).toString("base64"));

export async function createP204bReplicaFixture() {
  const cleanup = [];
  const fixture = p204b.endpointFixture({ after: fn => cleanup.push(fn) });
  try {
    const plaintext = Buffer.alloc(512, 77);
    const wire = await fixture.queue(plaintext);
    const id = p204b.idOf(wire);
    assert.equal(fixture.attempt(id), wire);
    assert.equal(p204b.row(fixture.sd, id).state, "sent-unconfirmed");
    const body = JSON.parse(wire).body;
    const objectDigest = createHash("sha256").update(Buffer.from(wire, "utf8")).digest("base64url");
    assert.ok(Buffer.byteLength(wire, "utf8") <= 1536);
    const holder = Buffer.alloc(32, 0x12).toString("base64url");
    const grant = {
      network: body.network, holder, sender: body.sender, recipient: body.recipient,
      id, digest: objectDigest, issued: fixture.state.time,
      expires: Math.min(body.expires, fixture.state.time + 1_000),
    };
    const grantFields = ["network", "holder", "sender", "recipient", "id", "digest", "issued", "expires"];
    const grantBytes = Buffer.from(JSON.stringify([
      "synapse/research/p2-05/replica-grant/v1", "put/get",
      ...grantFields.map(key => grant[key]),
    ]));
    const signature = Buffer.from(await webcrypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" }, p204b.B.k.privateKey, grantBytes,
    )).toString("base64url");
    const scope = {
      network: body.network, holder, id, digest: objectDigest, grant, signature,
      recipientSpki: p204b.B.spki, now: fixture.state.time,
    };
    return {
      wire,
      scope,
      async acceptRecovered(recovered) {
        assert.equal(recovered, wire, "IndexedDB recovery changed the signed P2-04b envelope");
        assert.equal(p204b.count(fixture.rd), 0, "recipient store changed before acceptance");
        const accepted = await fixture.receive(recovered, {
          afterCommit: () => assert.equal(p204b.count(fixture.rd), 1),
        });
        assert.deepEqual(accepted.plaintext, plaintext);
        assert.equal(p204b.row(fixture.sd, id).state, "sent-unconfirmed",
          "recovery alone must not mark sender delivery complete");
        const receipt = JSON.parse(accepted.ack);
        assert.notEqual(receipt.body.digest, objectDigest,
          "recipient receipt digest must bind the signed envelope, not holder object bytes");
        const receiptStatus = await fixture.acknowledge(accepted.ack);
        assert.equal(receiptStatus, "acknowledged");
        assert.equal(p204b.row(fixture.sd, id).state, "acknowledged");
        return {
          plaintextBytes: accepted.plaintext.length,
          recipientRows: p204b.count(fixture.rd),
          senderStateBeforeReceipt: "sent-unconfirmed",
          receiptStatus,
          senderStateAfterReceipt: p204b.row(fixture.sd, id).state,
          receiptDigest: receipt.body.digest,
          replicaDigest: objectDigest,
        };
      },
      dispose() {
        for (const fn of cleanup.splice(0).reverse()) fn();
      },
    };
  } catch (error) {
    for (const fn of cleanup.splice(0).reverse()) fn();
    throw error;
  }
}
