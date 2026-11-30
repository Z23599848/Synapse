// Local fixture runner for a single holder operation in a fresh Node process.
import { createPublicKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { openHolder } from "./offline-replication-holder.mjs";

const request = JSON.parse(readFileSync(0, "utf8"));
let holder;
try {
  const { path, network, holderPin, recipient, publicKey, time, grant, caller, operation } = request;
  holder = openHolder(path, {
    network, holder: holderPin, recipients: new Map([[recipient, createPublicKey(publicKey)]]),
  }, {
    clock: () => time,
    admit: () => request.admission === true,
    allow: () => request.consent === true,
    withdrawn: () => request.withdrawn === true,
    global: { bytes: 1536, objects: 1 }, recipient: { bytes: 1536, objects: 1 },
  }, { provision: operation === "provision" });
  const signature = Buffer.from(request.signature, "base64url");
  let value;
  switch (operation) {
    case "provision": value = "provisioned"; break;
    case "put": value = holder.put(caller, grant, signature, Buffer.from(request.wire, "base64url")); break;
    case "get": value = holder.get(caller, grant, signature).toString("base64url"); break;
    default: throw Error("unknown fixture operation");
  }
  console.log(JSON.stringify({ ok: true, value }));
} catch (error) {
  console.log(JSON.stringify({ ok: false, error: error.message }));
} finally {
  holder?.close();
}
