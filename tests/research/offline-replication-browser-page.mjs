import { createIdentity, digest, encode64, decode64, randomNonce } from "../../src/identity/identity.mjs";
import { authenticatedPeerBinding, PeerLab } from "../../src/transport/session.mjs";

const check = (condition, message) => { if (!condition) throw Error(message); };
const exactKeys = (value, keys) => value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).join(",") === keys.join(",");
const decodeWire = (value, size) => {
  if (typeof value !== "string" || value.length !== Math.ceil(size * 4 / 3) ||
      !/^[A-Za-z0-9_-]+$/.test(value)) throw Error("Invalid replica object encoding");
  const raw = atob(value.replaceAll("-", "+").replaceAll("_", "/"));
  const bytes = Uint8Array.from(raw, c => c.charCodeAt(0));
  if (bytes.length !== size || encode64(bytes) !== value) throw Error("Noncanonical replica object encoding");
  return bytes;
};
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
  async function pair(identity, { deferOutbound = false } = {}) {
    const state = {
      closed: false, label: null, pending: new Map(), seenRequests: new Set(), issuedRequests: new Set(),
      replyEnqueued: 0, replyWireReleases: 0, outboundWaiting: false, releaseOutbound: null,
      trace: [], statuses: [], clientError: null, handlerError: null,
      deferOutboundCheck: false, afterDigest: null, afterStoreCommit: null,
    };
    const noteStatus = status => { if (state.statuses.length < 12) state.statuses.push(String(status)); };
    const caller = new PeerLab(identity, holder.peerId, { onStatus: noteStatus });
    const targetOptions = deferOutbound ? {
      outboundAuthorization: {
        timeoutMs: 1500,
        check: () => {
          if (!state.deferOutboundCheck) return true;
          state.outboundWaiting = true;
          return new Promise(resolve => { state.releaseOutbound = resolve; });
        },
      },
    } : {};
    const target = new PeerLab(holder, identity.peerId, { ...targetOptions, onStatus: noteStatus });
    active.push(caller, target);
    function closeSession() {
      if (state.closed) return;
      state.closed = true;
      for (const entry of state.pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(Error(`session closed before response [${state.statuses.slice(-4).join("|")} trace=${state.trace.join("|")} client=${state.clientError ?? ""} handler=${state.handlerError ?? ""}]`));
      }
      state.pending.clear();
    }
    check(authenticatedPeerBinding(caller.protocol) === null, "binding before authentication");
    await caller.accept(await target.answer(await caller.offer()));
    await until(() => caller.channel && target.channel);
    caller.channel.addEventListener("close", closeSession, { once: true });
    target.channel.addEventListener("close", closeSession, { once: true });
    await until(() => caller.state === "ready" && target.state === "ready");
    check(authenticatedPeerBinding(caller.protocol)?.peerId === holder.peerId &&
      authenticatedPeerBinding(target.protocol)?.peerId === identity.peerId, "verified binding missing");
    return { caller, target, state };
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
      async function install(seq, through, expires = 4000) {
        const body = [snapshotDomain, network, holder.peerId, recipient.peerId, seq, 1000, expires, through];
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
      function attach(link) {
        const { caller, target, state } = link;
        for (const { channel } of [caller, target]) {
          channel.addEventListener("message", ({ data }) => {
            if (typeof data !== "string") return;
            frameSizes.push(utf(data).length);
            try {
              const frame = JSON.parse(data);
              if (frame.type !== "DISCOVERY") return;
              const message = JSON.parse(frame.payload);
              if (message.v === 0 && message.type === "REPLICA_RESULT") state.replyWireReleases++;
            } catch {}
          });
        }
        function liveDecision(op, peer) {
          const allowedPeer = op === "put" ? grant.sender : grant.recipient;
          if (!peer || authenticatedPeerBinding(target.protocol)?.peerId !== peer) return "binding-lost";
          if (peer !== allowedPeer) return "wrong-role";
          if (clock >= grant.expires) return "grant-expired";
          return policy();
        }
        target.protocol.setDiscoveryHandler(async payload => {
          try {
          state.trace.push("handler-start");
          const req = JSON.parse(payload);
          check(JSON.stringify(req) === payload && exactKeys(req, ["v", "type", "id", "body"]) &&
            req.v === 0 && ["REPLICA_PUT", "REPLICA_GET"].includes(req.type), "request fixture");
          const op = req.type === "REPLICA_PUT" ? "put" : "get";
          const peer = authenticatedPeerBinding(target.protocol)?.peerId;
          const id = req.id;
          decode64(id, 16);
          let decision = "wrong-role";
          let result = { operation: op, status: "unavailable" };
          if (state.seenRequests.has(id)) {
            decision = "request-replay";
          } else if (state.seenRequests.size >= 16) {
            decision = "request-budget-exceeded";
          } else {
            state.seenRequests.add(id);
            const allowedPeer = op === "put" ? grant.sender : grant.recipient;
            if (peer !== allowedPeer) {
              decision = "wrong-role";
            } else {
              const body = req.body;
              const expectedBodyKeys = op === "put" ? ["grant", "signature", "wire"] : ["grant", "signature"];
              check(exactKeys(body, expectedBodyKeys), "request fixture shape");
              check(exactKeys(body.grant, grantFields) && JSON.stringify(body.grant) === JSON.stringify(grant), "grant scope");
              check(await verify(recipient.publicKey,
                [grantDomain, "put/get", ...grantFields.map(key => body.grant[key])], body.signature), "grant signature");
              state.trace.push("grant-verified");
              decision = liveDecision(op, peer);
              if (decision === "allowed" && op === "put") {
                const decoded = decodeWire(body.wire, size);
                check(decoded.length === size && encode64(decoded) === body.wire, "object encoding");
                let objectDigest;
                try { objectDigest = await digest(decoded); }
                catch (error) { state.trace.push(`digest-error:${error?.message ?? error}`); throw error; }
                state.trace.push("digest-complete");
                if (state.afterDigest) {
                  const boundary = state.afterDigest;
                  state.afterDigest = null;
                  await boundary();
                }
                check(objectDigest === grant.digest, "object integrity");
                decision = liveDecision(op, peer);
                if (decision === "allowed") {
                  row = body.wire;
                  if (state.afterStoreCommit) {
                    const boundary = state.afterStoreCommit;
                    state.afterStoreCommit = null;
                    await boundary();
                  }
                  decision = liveDecision(op, peer);
                  if (decision === "allowed") {
                    result = {
                      operation: op, status: "stored", grantDigest,
                      objectDigest: grant.digest, length: size,
                    };
                  }
                }
              } else if (decision === "allowed") {
                if (row === null) {
                  decision = "replica-missing";
                } else {
                  result = {
                    operation: op, status: "replica", grantDigest,
                    objectDigest: grant.digest, length: size, wire: row,
                  };
                }
              }
            }
          }
          if (state.closed) return;
          const currentBinding = authenticatedPeerBinding(target.protocol)?.peerId;
          if (!peer || currentBinding !== peer) {
            observations.push("binding-lost");
            return;
          }
          const enqueueDecision = liveDecision(op, peer);
          if (result.status !== "unavailable" && enqueueDecision !== "allowed") {
            decision = enqueueDecision;
            result = { operation: op, status: "unavailable" };
          }
          observations.push(decision);
          const response = JSON.stringify({ v: 0, type: "REPLICA_RESULT", id, body: result });
          payloadSizes.push(utf(response).length);
          state.trace.push(`pre-enqueue:${decision}:${result.status}`);
          target.protocol.sendDiscovery(response);
          state.replyEnqueued++;
          state.trace.push("enqueued");
          } catch (error) {
            state.handlerError = error?.message ?? String(error);
            throw error;
          }
        });
        caller.protocol.setDiscoveryHandler(payload => {
          try {
          const parsed = JSON.parse(payload);
          state.trace.push("client-response");
          check(JSON.stringify(parsed) === payload && exactKeys(parsed, ["v", "type", "id", "body"]),
            "result canonical");
          const entry = state.pending.get(parsed.id);
          check(entry && authenticatedPeerBinding(caller.protocol)?.peerId === holder.peerId, "unsolicited result");
          check(parsed.v === 0 && parsed.type === "REPLICA_RESULT" && parsed.id === entry.id,
            "result correlation");
          const body = parsed.body;
          check(body.operation === entry.operation, "result verb");
          if (body.status === "unavailable") {
            check(exactKeys(body, ["operation", "status"]), "private denial fields");
          } else if (entry.operation === "put") {
            check(body.status === "stored" &&
              exactKeys(body, ["operation", "status", "grantDigest", "objectDigest", "length"]),
              "put result shape");
          } else {
            check(body.status === "replica" &&
              exactKeys(body, ["operation", "status", "grantDigest", "objectDigest", "length", "wire"]),
              "get result shape");
          }
          if (body.status !== "unavailable") {
            check(body.grantDigest === grantDigest && body.objectDigest === grant.digest &&
              body.length === size, "object binding");
            if (entry.operation === "get") {
              const returned = decodeWire(body.wire, size);
              check(encode64(returned) === body.wire && body.wire === encode64(wire),
                "byte equality");
            } else {
              check(!Object.hasOwn(body, "wire"), "put result leaked object");
            }
          }
          entry.resolve(body.status);
          } catch (error) {
            state.clientError = error?.message ?? String(error);
            throw error;
          }
        });
      }
      for (const link of links) attach(link);
      async function request(link, operation, id = randomNonce(), { allowOverBudgetProbe = false } = {}) {
        const { caller, state } = link;
        check(!state.closed && ["put", "get"].includes(operation), "invalid session request");
        check(state.pending.size < 4 && !state.pending.has(id), "in-flight request budget");
        decode64(id, 16);
        if (!state.issuedRequests.has(id)) {
          check(allowOverBudgetProbe || state.issuedRequests.size < 16, "session request budget");
          state.issuedRequests.add(id);
        }
        const put = operation === "put";
        const payload = JSON.stringify({
          v: 0, type: put ? "REPLICA_PUT" : "REPLICA_GET", id,
          body: { grant, signature: sig, ...(put ? { wire: encode64(wire) } : {}) },
        });
        payloadSizes.push(utf(payload).length);
        let entry;
        let waitForResult;
        waitForResult = new Promise((resolve, reject) => {
          entry = {
            id, operation, resolve, reject,
            timer: setTimeout(() => {
              state.pending.delete(id);
              reject(Error("replica request timed out"));
            }, 5000),
          };
          state.pending.set(id, entry);
        });
        try {
          caller.protocol.sendDiscovery(payload);
        } catch (error) {
          clearTimeout(entry.timer);
          state.pending.delete(id);
          entry.reject(error);
        }
        try {
          return await waitForResult;
        } catch (error) {
          throw Error(`${state.label ?? mode}/${operation}: ${error?.message ?? error}`);
        } finally {
          clearTimeout(entry.timer);
          if (state.pending.get(id) === entry) state.pending.delete(id);
        }
      }

      const [putLink, getLink] = links;
      const cases = [];
      if (mode === "fresh-snapshot") {
        check(await request(putLink, "put") === "unavailable" && observations.at(-1) === "policy-unavailable", "missing snapshot");
        cases.push("missing snapshot denies");
        await install(1, null);
      }

      putLink.state.afterDigest = async () => {
        if (mode === "injected-control") localWithdrawal = true;
        else clock = grant.expires;
      };
      const digestRaceResult = await request(putLink, "put");
      const digestRaceDecision = mode === "injected-control" ? "known-withdrawal" : "grant-expired";
      check(digestRaceResult === "unavailable" && row === null &&
        observations.at(-1) === digestRaceDecision, "policy loss after async digest");
      if (mode === "fresh-snapshot") check(row === null, "expired grant committed");
      cases.push("policy rechecked after async digest");
      localWithdrawal = false;
      clock = 1100;

      putLink.state.afterStoreCommit = async () => {
        if (mode === "injected-control") localWithdrawal = true;
        else clock = grant.expires;
      };
      check(await request(putLink, "put") === "unavailable" && row === encode64(wire),
        "policy loss after store commit");
      cases.push("policy rechecked after store commit before reply");
      localWithdrawal = false;
      clock = 1100;
      check(await request(putLink, "put") === "stored", "holder store after denied reply");

      check(await request(putLink, "get") === "unavailable" && observations.at(-1) === "wrong-role", "sender get");
      check(await request(getLink, "put") === "unavailable" && observations.at(-1) === "wrong-role", "recipient put");
      cases.push("role-specific put and get");

      putLink.caller.close();
      putLink.target.close();
      check(authenticatedPeerBinding(putLink.target.protocol) === null, "closed binding");
      check(await request(getLink, "get") === "replica", "offline sender recovery");
      cases.push("recipient recovers ciphertext after sender disconnect");

      const replayId = randomNonce();
      check(await request(getLink, "get", replayId) === "replica", "first session request");
      check(await request(getLink, "get", replayId) === "unavailable" &&
        observations.at(-1) === "request-replay", "same-session replay");
      const freshReplay = await pair(recipient);
      const freshReplayLink = { ...freshReplay, state: freshReplay.state };
      attach(freshReplayLink);
      check(await request(freshReplayLink, "get", replayId) === "replica",
        "fresh-session request budget");
      freshReplayLink.caller.close();
      freshReplayLink.target.close();
      cases.push("replay budget is per authenticated session");

      const deferredLink = await pair(recipient, { deferOutbound: true });
      deferredLink.state.label = "deferred";
      attach(deferredLink);
      deferredLink.state.deferOutboundCheck = true;
      const deferredRequest = request(deferredLink, "get").then(
        value => ({ value }), error => ({ error }),
      );
      await until(() => deferredLink.state.outboundWaiting &&
        deferredLink.state.replyEnqueued === 1);
      check(deferredLink.state.replyWireReleases === 0,
        "queued result released before authorization");
      deferredLink.caller.close();
      deferredLink.target.close();
      deferredLink.state.releaseOutbound?.(false);
      const deferredOutcome = await deferredRequest;
      check(deferredOutcome.error?.message.includes("session closed before response") &&
        deferredLink.state.replyEnqueued === 1 &&
        deferredLink.state.replyWireReleases === 0 && deferredLink.state.pending.size === 0,
        "close cancels pending request before wire release");
      cases.push("queued reply is distinct from wire release; close cancels pending request");

      if (mode === "fresh-snapshot") await install(2, 1000, 2000);
      else localWithdrawal = true;
      check(await request(getLink, "get") === "unavailable" &&
        observations.at(-1) === "known-withdrawal", "known withdrawal");
      cases.push("known withdrawal denies recovery");
      if (mode === "fresh-snapshot") {
        clock = 2000;
        check(await request(getLink, "get") === "unavailable" &&
          observations.at(-1) === "policy-unavailable", "stale snapshot");
        cases.push("stale snapshot denies recovery");
      }
      while (getLink.state.seenRequests.size < 16) {
        check(await request(getLink, "get") === "unavailable", "bounded session budget fill");
      }
      check(getLink.state.seenRequests.size === 16, "session replay state limit");
      check(await request(getLink, "get", randomNonce(), { allowOverBudgetProbe: true }) === "unavailable" &&
        observations.at(-1) === "request-budget-exceeded" &&
        getLink.state.seenRequests.size === 16, "over-budget request");
      cases.push("replay and request state are capped at 16 per session");
      report.push({
        mode, physicalHosts: 1, objectBytes: size, maxPayloadBytes: Math.max(...payloadSizes),
        maxObservedFrameBytes: Math.max(...frameSizes), requests: observations.length,
        queuedReplies: links.reduce((total, link) => total + link.state.replyEnqueued, 0) +
          freshReplayLink.state.replyEnqueued + deferredLink.state.replyEnqueued,
        wireReplies: links.reduce((total, link) => total + link.state.replyWireReleases, 0) +
          freshReplayLink.state.replyWireReleases + deferredLink.state.replyWireReleases,
        deferredReply: {
          queued: deferredLink.state.replyEnqueued,
          released: deferredLink.state.replyWireReleases,
        },
        cases,
      });
      getLink.caller.close();
      getLink.target.close();
    }
    return report;
  } finally {
    for (const link of active) link.close();
  }
}
