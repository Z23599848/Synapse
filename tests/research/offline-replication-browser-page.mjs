import { createIdentity, digest, encode64, decode64, randomNonce } from "../../src/identity/identity.mjs";
import { authenticatedPeerBinding, PeerLab } from "../../src/transport/session.mjs";

const check = (condition, message) => { if (!condition) throw Error(message); };
const utf = text => new TextEncoder().encode(text);
const alg = { name: "ECDSA", hash: "SHA-256" };
const grantDomain = "synapse/research/p2-05/replica-grant/v1";
const snapshotDomain = "synapse/research/p2-05/withdrawal-snapshot/v1";
const grantFields = ["network", "holder", "sender", "recipient", "id", "digest", "issued", "expires"];
const size = 1536;

async function until(condition) {
  const deadline = performance.now() + 15_000;
  while (!condition()) {
    if (performance.now() >= deadline) throw Error("browser fixture timed out");
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

const signature = async (identity, body) => encode64(await crypto.subtle.sign(alg, identity.privateKey, utf(JSON.stringify(body))));
const verify = (key, body, sig) => crypto.subtle.verify(alg, key, decode64(sig, 64), utf(JSON.stringify(body)));

export async function runReplicaBrowser() {
  const [sender, recipient, holder] = await Promise.all([createIdentity(), createIdentity(), createIdentity()]);
  const network = await digest(utf("synthetic browser replica network"));
  const dataKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt"]);
  const wire = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: crypto.getRandomValues(new Uint8Array(12)) }, dataKey, new Uint8Array(size - 16),
  ));
  const grant = {
    network, holder: holder.peerId, sender: sender.peerId, recipient: recipient.peerId,
    id: randomNonce(), digest: await digest(wire), issued: 1000, expires: 3000,
  };
  const sig = await signature(recipient, [grantDomain, "put/get", ...grantFields.map(key => grant[key])]);
  const grantDigest = await digest(utf(JSON.stringify([grantDomain, "put/get", ...grantFields.map(key => grant[key])])));
  const active = [];
  const report = [];
  async function pair(identity) {
    const caller = new PeerLab(identity, holder.peerId);
    const target = new PeerLab(holder, identity.peerId);
    active.push(caller, target);
    check(authenticatedPeerBinding(caller.protocol) === null, "binding before authentication");
    await caller.accept(await target.answer(await caller.offer()));
    await until(() => caller.state === "ready" && target.state === "ready");
    check(authenticatedPeerBinding(caller.protocol)?.peerId === holder.peerId &&
      authenticatedPeerBinding(target.protocol)?.peerId === identity.peerId, "verified binding missing");
    return { caller, target };
  }

  try {
    const storage = await pair(sender);
    const recovery = await pair(recipient);
    for (const mode of ["injected-control", "fresh-snapshot"]) {
      // Each mode uses a fresh pair and per-session bounded request state.
      const links = mode === "injected-control" ? [storage, recovery] : [await pair(sender), await pair(recipient)];
      let clock = 1100, localWithdrawal = false, snapshot = null, row = null;
      const observations = [];
      const payloadSizes = [];
      const frameSizes = [];
      const observed = new Set();
      const pending = new Map();
      async function install(seq, through) {
        const body = [snapshotDomain, network, holder.peerId, recipient.peerId, seq, 1000, 2000, through];
        const signed = await signature(recipient, body);
        check(await verify(recipient.publicKey, body, signed), "snapshot verification");
        check(!snapshot || (seq > snapshot.seq && (snapshot.through === null || through >= snapshot.through)), "snapshot monotonicity");
        snapshot = { seq, expires: body[6], through };
      }
      function policy() {
        if (mode === "injected-control") return localWithdrawal ? "known-withdrawal" : "allowed";
        if (!snapshot || clock >= snapshot.expires) return "policy-unavailable";
        return snapshot.through !== null && grant.issued <= snapshot.through ? "known-withdrawal" : "allowed";
      }
      for (const { caller, target } of links) {
        for (const { channel } of [caller, target]) {
          channel.addEventListener("message", ({ data }) => {
            if (typeof data === "string") frameSizes.push(utf(data).length);
          });
        }
        target.protocol.setDiscoveryHandler(async payload => {
          const req = JSON.parse(payload);
          check(req?.v === 0 && ["REPLICA_PUT", "REPLICA_GET"].includes(req.type) &&
            Object.keys(req).join(",") === "v,type,id,body", "request fixture");
          const op = req.type === "REPLICA_PUT" ? "put" : "get";
          const peer = authenticatedPeerBinding(target.protocol)?.peerId;
          const allowedPeer = op === "put" ? grant.sender : grant.recipient;
          const id = req.id;
          decode64(id, 16);
          check(!observed.has(id) && observed.size < 16, "request budget");
          observed.add(id);
          let result = { operation: op, status: "unavailable" };
          let decision = "wrong-role";
          if (peer === allowedPeer) {
            const body = req.body;
            const keys = Object.keys(body);
            check(keys.join(",") === (op === "put" ? "grant,signature,wire" : "grant,signature"), "request fixture shape");
            check(JSON.stringify(body.grant) === JSON.stringify(grant), "grant scope");
            check(await verify(recipient.publicKey, [grantDomain, "put/get", ...grantFields.map(key => body.grant[key])], body.signature), "grant signature");
            decision = policy();
            if (decision === "allowed" && clock < grant.expires) {
              // Only a bounded synthetic fixture is used. Check policy and binding
              // after async hashing and again immediately before enqueueing a result.
              if (op === "put") {
                check(body.wire.length === 2048, "encoded object size");
                const decoded = Uint8Array.from(atob(body.wire.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0));
                check(decoded.length === size && encode64(decoded) === body.wire && await digest(decoded) === grant.digest, "object integrity");
                if (policy() === "allowed" && authenticatedPeerBinding(target.protocol)?.peerId === peer) row = body.wire;
              }
              if (row && policy() === "allowed" && authenticatedPeerBinding(target.protocol)?.peerId === peer) {
                result = {
                  operation: op, status: op === "put" ? "stored" : "replica",
                  grantDigest, objectDigest: grant.digest, length: size,
                  ...(op === "get" ? { wire: row } : {}),
                };
              }
            }
          }
          observations.push(decision);
          const response = JSON.stringify({ v: 0, type: "REPLICA_RESULT", id, body: result });
          payloadSizes.push(utf(response).length);
          target.protocol.sendDiscovery(response);
        });
        caller.protocol.setDiscoveryHandler(payload => {
          const parsed = JSON.parse(payload);
          const entry = pending.get(parsed.id);
          check(entry && entry.link === caller && authenticatedPeerBinding(caller.protocol)?.peerId === holder.peerId, "unsolicited result");
          check(parsed.v === 0 && parsed.type === "REPLICA_RESULT" && parsed.body.operation === entry.operation, "result correlation");
          check(entry.result === undefined, "duplicate result");
          entry.result = parsed.body;
        });
      }
      async function request({ caller }, operation) {
        check(pending.size === 0, "one in-flight fixture bound");
        const id = randomNonce();
        const put = operation === "put";
        const payload = JSON.stringify({
          v: 0, type: put ? "REPLICA_PUT" : "REPLICA_GET", id,
          body: { grant, signature: sig, ...(put ? { wire: encode64(wire) } : {}) },
        });
        const entry = { link: caller, operation };
        pending.set(id, entry);
        payloadSizes.push(utf(payload).length);
        try {
          caller.protocol.sendDiscovery(payload);
          await until(() => entry.result !== undefined);
          const result = entry.result;
          if (result.status === "unavailable") check(Object.keys(result).length === 2, "private denial fields");
          else {
            check(result.grantDigest === grantDigest && result.objectDigest === grant.digest && result.length === size, "object binding");
            if (result.status === "replica") check(result.wire === encode64(wire), "byte equality");
            else check(result.status === "stored" && !Object.hasOwn(result, "wire"), "storage result");
          }
          return result.status;
        } finally { pending.delete(id); }
      }
      const [putLink, getLink] = links;
      if (mode === "fresh-snapshot") {
        check(await request(putLink, "put") === "unavailable" && observations.at(-1) === "policy-unavailable", "missing snapshot");
        await install(1, null);
      }
      check(await request(putLink, "put") === "stored", "holder store");
      check(await request(putLink, "get") === "unavailable" && observations.at(-1) === "wrong-role", "sender get");
      check(await request(getLink, "put") === "unavailable" && observations.at(-1) === "wrong-role", "recipient put");
      putLink.caller.close();
      putLink.target.close();
      check(authenticatedPeerBinding(putLink.target.protocol) === null, "closed binding");
      check(await request(getLink, "get") === "replica", "offline sender recovery");
      if (mode === "fresh-snapshot") await install(2, 1000);
      else localWithdrawal = true;
      check(await request(getLink, "get") === "unavailable" && observations.at(-1) === "known-withdrawal", "known withdrawal");
      if (mode === "fresh-snapshot") {
        clock = 2000;
        check(await request(getLink, "get") === "unavailable" && observations.at(-1) === "policy-unavailable", "stale snapshot");
      }
      report.push({
        mode, physicalHosts: 1, objectBytes: size, maxPayloadBytes: Math.max(...payloadSizes),
        maxObservedFrameBytes: Math.max(...frameSizes), requests: observations.length,
      });
      getLink.caller.close();
      getLink.target.close();
    }
    return report;
  } finally {
    for (const link of active) link.close();
  }
}
