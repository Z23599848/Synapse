// Run: set CHROME_BIN to a local Chromium/Chrome executable, then node this file.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { createP204bReplicaFixture } from "./offline-replication-p204b-adapter.mjs";

const root = resolve(import.meta.dirname, "../..");
const page = "/tests/research/offline-replication-browser-page.mjs";
const indexeddbModule = "/tests/research/offline-replication-indexeddb.mjs";
const routes = new Set([page, indexeddbModule, "/src/identity/identity.mjs", "/src/transport/session.mjs"]);
const server = createServer(async (req, res) => {
  if (req.url === "/") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end("<!doctype html><title>Replica research fixture</title>");
    return;
  }
  if (!routes.has(req.url)) { res.writeHead(404).end(); return; }
  try {
    const content = await readFile(join(root, req.url));
    res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store" });
    res.end(content);
  } catch { res.writeHead(500).end(); }
});
const candidates = [process.env.CHROME_BIN, "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean);
let exe;
for (const candidate of candidates) {
  try { await access(candidate); exe = candidate; break; } catch {}
}
assert.ok(exe, "Set CHROME_BIN to the local Chromium/Chrome executable");
const profile = await mkdtemp(join(tmpdir(), "synapse-replica-chrome-"));
let chrome, ws, deliveryFixture;
const browserContexts = [], browserTargets = [];
const pending = new Map();
let serial = 0;
const cmd = (method, params = {}, sessionId, timeout = 15_000) => new Promise((resolve, reject) => {
  const id = ++serial;
  const timer = setTimeout(() => { pending.delete(id); reject(Error(`CDP timeout: ${method}`)); }, timeout);
  pending.set(id, { resolve, reject, timer });
  ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
});
async function openContextPage(browserContextId) {
  const { targetId } = await cmd("Target.createTarget", { url: "about:blank", browserContextId });
  browserTargets.push(targetId);
  const { sessionId } = await cmd("Target.attachToTarget", { targetId, flatten: true });
  await cmd("Page.enable", {}, sessionId);
  const url = `http://127.0.0.1:${server.address().port}/`;
  const origin = new URL(url).origin;
  await cmd("Page.navigate", { url }, sessionId);
  const deadline = Date.now() + 10_000;
  let loaded = false;
  while (!loaded && Date.now() < deadline) {
    const current = await cmd("Runtime.evaluate", { expression: "location.origin", returnByValue: true }, sessionId);
    loaded = current.result.value === origin;
    if (!loaded) await pause(50);
  }
  assert.ok(loaded, "isolated research page did not load on loopback");
  return { targetId, sessionId };
}
async function invokePage(target, method, value) {
  const argsExpression = method === "putReplica"
    ? `${JSON.stringify(value.scope)}, ${JSON.stringify(value.wire)}`
    : JSON.stringify(value);
  const expression = `import(${JSON.stringify(indexeddbModule)}).then(m => m.${method}(${argsExpression}))`;
  const result = await cmd("Runtime.evaluate", {
    expression, awaitPromise: true, returnByValue: true,
  }, target.sessionId, 30_000);
  if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  return result.result.value;
}
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  chrome = spawn(exe, [
    "--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
    "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0", "--user-data-dir=" + profile, "about:blank",
  ], { stdio: "ignore", windowsHide: true });
  let launchError;
  chrome.on("error", error => { launchError = error; });
  let port;
  const deadline = Date.now() + 15_000;
  while (!port && Date.now() < deadline) {
    if (launchError) throw launchError;
    if (chrome.exitCode !== null) throw Error("Chrome exited before debugging was available");
    const candidate = (await readFile(join(profile, "DevToolsActivePort"), "utf8").catch(() => "")).split("\n")[0];
    if (/^\d+$/.test(candidate)) port = candidate;
    else await pause(100);
  }
  assert.ok(port, "DevTools port");
  const info = await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(5_000) })).json();
  ws = new WebSocket(info.webSocketDebuggerUrl);
  await once(ws, "open", { signal: AbortSignal.timeout(5_000) });
  ws.addEventListener("message", ({ data }) => {
    const response = JSON.parse(data);
    const entry = pending.get(response.id);
    if (!entry) return;
    pending.delete(response.id);
    clearTimeout(entry.timer);
    if (response.error) entry.reject(Error(response.error.message));
    else entry.resolve(response.result);
  });
  const { targetId } = await cmd("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cmd("Target.attachToTarget", { targetId, flatten: true });
  await cmd("Page.enable", {}, sessionId);
  await cmd("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/` }, sessionId);
  const loadDeadline = Date.now() + 10_000;
  let isLocal;
  while (!isLocal && Date.now() < loadDeadline) {
    const current = await cmd("Runtime.evaluate", { expression: "location.hostname", returnByValue: true }, sessionId);
    isLocal = current.result.value === "127.0.0.1";
    if (!isLocal) await pause(50);
  }
  assert.ok(isLocal, "Research page did not load on loopback");
  const result = await cmd("Runtime.evaluate", {
    expression: `import(${JSON.stringify(page)}).then(m => m.runReplicaBrowser())`,
    awaitPromise: true, returnByValue: true,
  }, sessionId, 120_000);
  if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  assert.deepEqual(result.result.value.map(mode => mode.mode), ["injected-control", "fresh-snapshot"]);
  const requiredCases = [
    "policy rechecked after async digest",
    "policy rechecked after store commit before reply",
    "queued reply is distinct from wire release; close cancels pending request",
    "replay and request state are capped at 16 per session",
    "recipient recovers ciphertext after sender disconnect",
    "known withdrawal denies recovery",
  ];
  for (const mode of result.result.value) {
    for (const testCase of requiredCases) assert.ok(mode.cases.includes(testCase), `${mode.mode}: ${testCase}`);
    assert.equal(mode.deferredReply.queued, 1);
    assert.equal(mode.deferredReply.released, 0);
    assert.ok(mode.wireReplies >= 1);
  }
  assert.ok(result.result.value[1].cases.includes("missing snapshot denies"));
  assert.ok(result.result.value[1].cases.includes("stale snapshot denies recovery"));

  deliveryFixture = await createP204bReplicaFixture();
  const { browserContextId: holderContext } = await cmd("Target.createBrowserContext");
  browserContexts.push(holderContext);
  const { browserContextId: recipientContext } = await cmd("Target.createBrowserContext");
  browserContexts.push(recipientContext);

  const holderFirstPage = await openContextPage(holderContext);
  const tamperedScope = {
    ...deliveryFixture.scope,
    digest: (deliveryFixture.scope.digest[0] === "A" ? "B" : "A") +
      deliveryFixture.scope.digest.slice(1),
  };
  await assert.rejects(invokePage(holderFirstPage, "putReplica", {
    scope: tamperedScope, wire: deliveryFixture.wire,
  }));
  const stored = await invokePage(holderFirstPage, "putReplica", {
    scope: deliveryFixture.scope, wire: deliveryFixture.wire,
  });
  assert.equal(stored.stored, true);
  assert.deepEqual(await invokePage(holderFirstPage, "putReplica", {
    scope: deliveryFixture.scope, wire: deliveryFixture.wire,
  }), stored, "identical replica write was not idempotent");
  assert.equal(stored.byteLength, Buffer.byteLength(deliveryFixture.wire, "utf8"));
  assert.equal(stored.digest, deliveryFixture.scope.digest);

  await cmd("Target.closeTarget", { targetId: holderFirstPage.targetId });
  const holderSecondPage = await openContextPage(holderContext);
  const recovered = await invokePage(holderSecondPage, "getReplica", deliveryFixture.scope);
  assert.ok(recovered);
  assert.equal(recovered.wire, deliveryFixture.wire, "IndexedDB page-reopen recovery");
  assert.equal(recovered.digest, deliveryFixture.scope.digest);

  const isolatedPage = await openContextPage(recipientContext);
  const isolatedRead = await invokePage(isolatedPage, "getReplica", deliveryFixture.scope);
  assert.equal(isolatedRead, null, "separate BrowserContext shared IndexedDB state");

  const receipt = await deliveryFixture.acceptRecovered(recovered.wire);
  assert.equal(receipt.plaintextBytes, 512);
  assert.equal(receipt.recipientRows, 1);
  assert.equal(receipt.senderStateBeforeReceipt, "sent-unconfirmed");
  assert.equal(receipt.receiptStatus, "acknowledged");
  assert.equal(receipt.senderStateAfterReceipt, "acknowledged");
  console.log(JSON.stringify({
    browser: info.Browser,
    cases: result.result.value,
    indexeddb: {
      isolatedBrowserContexts: 2,
      pageReopenRecoveredBytes: recovered.byteLength,
      isolatedContextRead: isolatedRead,
      p204bAcceptanceReceipt: receipt,
    },
  }));
} finally {
  for (const targetId of browserTargets) {
    try { await cmd("Target.closeTarget", { targetId }, undefined, 3_000); } catch {}
  }
  for (const browserContextId of browserContexts) {
    try { await cmd("Target.disposeBrowserContext", { browserContextId }, undefined, 3_000); } catch {}
  }
  deliveryFixture?.dispose();
  ws?.close();
  for (const entry of pending.values()) clearTimeout(entry.timer);
  chrome?.kill();
  if (chrome && chrome.exitCode === null) await Promise.race([once(chrome, "exit").catch(() => {}), pause(2000)]);
  if (server.listening) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
