// Real 3-tab headless Chromium test: consent-governed compute and fail-closed job guard over
// authenticated PeerLab + Multi-Paxos compute leases (CMP-001, SEC-002).
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {access, mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {once} from 'node:events';
import {performance} from 'node:perf_hooks';

const root = resolve(import.meta.dirname, '../..');
const routes = new Set([
  '/lab/governed-compute/index.html',
  '/lab/governed-compute/app.mjs',
  '/src/identity/identity.mjs',
  '/src/transport/session.mjs',
  '/src/consensus/ballot.mjs',
  '/src/consensus/wire.mjs',
  '/src/consensus/storage.mjs',
  '/src/consensus/paxos.mjs',
  '/src/consensus/peerlab-bridge.mjs',
  '/src/consensus/lease-coordinator.mjs',
  '/src/compute/governor.mjs',
  '/src/compute/job-guard.mjs',
  '/src/compute/governed-worker.mjs',
  '/src/compute/reference-kernels.mjs'
]);

const server = createServer(async (req, res) => {
  const path = req.url === '/lab/governed-compute/' ? '/lab/governed-compute/index.html' : req.url;
  if (req.method !== 'GET' || !routes.has(path)) {
    res.writeHead(404);
    res.end();
    return;
  }
  try {
    const bytes = await readFile(join(root, path));
    res.writeHead(200, {
      'Content-Type': path.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    res.end(bytes);
  } catch {
    res.writeHead(500);
    res.end();
  }
});

let exe;
for (const path of [
  process.env.CHROME_BIN,
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
].filter(Boolean)) {
  try {
    await access(path);
    exe = path;
    break;
  } catch {}
}
assert.ok(exe, 'Chrome/Chromium executable required');

const profile = await mkdtemp(join(tmpdir(), 'synapse-governed-compute-'));
let chrome;
let ws;
const pending = new Map();
let serial = 0;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(fn, ms, label = 'condition') {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const v = await fn();
    if (v) return v;
    await pause(100);
  }
  throw Error('Browser test deadline exceeded: ' + label);
}

function cmd(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const id = ++serial;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(Error('CDP timeout ' + method));
    }, 30000);
    pending.set(id, {resolve, reject, timer});
    ws.send(JSON.stringify({id, method, params, ...(sessionId ? {sessionId} : {})}));
  });
}

async function evaluate(s, expression) {
  const r = await cmd('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true}, s);
  if (r.exceptionDetails) {
    throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  }
  return r.result.value;
}

async function openTab(url) {
  const {targetId} = await cmd('Target.createTarget', {url: 'about:blank'});
  const {sessionId} = await cmd('Target.attachToTarget', {targetId, flatten: true});
  await cmd('Page.enable', {}, sessionId);
  await cmd('Page.navigate', {url}, sessionId);
  await until(() => evaluate(sessionId, "document.readyState==='complete' && !!window.govLab"), 15000, 'tab load');
  return sessionId;
}

async function connectAuthenticatedPair(tabA, idA, tabB, idB) {
  const offer = await evaluate(tabA, `window.govLab.offer(${JSON.stringify(idB)})`);
  const answer = await evaluate(tabB, `window.govLab.answer(${JSON.stringify(idA)}, ${JSON.stringify(offer)})`);
  await Promise.all([
    evaluate(tabA, `window.govLab.accept(${JSON.stringify(idB)}, ${JSON.stringify(answer)})`),
    evaluate(tabB, `window.govLab.waitReady(${JSON.stringify(idA)})`)
  ]);
}

const b64 = (bytes) => Buffer.from(bytes).toString('base64');
const MODEL = 'a'.repeat(64);
const frame = (over = {}) =>
  JSON.stringify({
    v: 1,
    jobId: 'job-1',
    shardId: 'layer-1',
    kernel: 'sum-u8',
    modelHash: MODEL,
    inputB64: b64([1, 2, 3, 4]),
    deadlineMs: 1000,
    ...over
  });
const HOLD = b64(Uint8Array.of(0, 0, 0x27, 0x10));
const sha256Hex = async (bytes) =>
  [...new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');

let chromeStderr = '';
const deadline = setTimeout(() => chrome?.kill('SIGKILL'), 120000);

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/lab/governed-compute/index.html';

  chrome = spawn(
    exe,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--disable-background-networking',
      '--disk-cache-size=1',
      '--disable-gpu-shader-disk-cache',
      '--disable-component-update',
      '--media-cache-size=1',
      '--no-first-run',
      '--no-default-browser-check',
      '--remote-debugging-port=0',
      '--user-data-dir=' + profile,
      'about:blank'
    ],
    {stdio: ['ignore', 'ignore', 'pipe']}
  );
  chrome.stderr?.on('data', (d) => {
    if (chromeStderr.length < 4096) chromeStderr += d.toString();
  });
  chrome.on('error', (e) => {
    chromeStderr += '\nspawn error: ' + e.message;
  });

  const port = await until(async () => {
    if (chrome.exitCode !== null) {
      throw Error('Chrome exited early (' + chrome.exitCode + '): ' + chromeStderr);
    }
    try {
      const p = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0].trim();
      return /^\d+$/.test(p) ? p : false;
    } catch {
      return false;
    }
  }, 20000, 'DevToolsActivePort').catch((e) => {
    throw Error(e.message + (chromeStderr ? '\nChrome stderr: ' + chromeStderr : ''));
  });

  const info = await (await fetch('http://127.0.0.1:' + port + '/json/version')).json();
  ws = new WebSocket(info.webSocketDebuggerUrl);
  await once(ws, 'open');
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    clearTimeout(p.timer);
    m.error ? p.reject(Error(m.error.message)) : p.resolve(m.result);
  });

  const tabs = await Promise.all([openTab(url), openTab(url), openTab(url)]);
  const [worker, requesterTab, observer] = tabs;
  const members = await Promise.all(tabs.map((t) => evaluate(t, 'window.govLab.createIdentity()')));
  const [workerId, requesterId] = members;
  assert.equal(new Set(members).size, 3);
  const rate = {capacity: 12, refillPerSec: 4, maxStrikes: 1000};
  await Promise.all(
    tabs.map((t) =>
      evaluate(t, `window.govLab.initCluster(${JSON.stringify({clusterId: 'cmp001-browser-01', members, models: [MODEL], rate})})`)
    )
  );

  await connectAuthenticatedPair(worker, workerId, requesterTab, requesterId);
  await connectAuthenticatedPair(worker, workerId, observer, members[2]);
  await connectAuthenticatedPair(requesterTab, requesterId, observer, members[2]);
  await evaluate(worker, 'window.govLab.electLeader()');

  const handle = (wire) => evaluate(worker, `window.govLab.handleFrame(${JSON.stringify(requesterId)}, ${JSON.stringify(wire)})`);
  const states = () => Promise.all(tabs.map((t) => evaluate(t, 'window.govLab.state()')));
  const replicated = (n, label) =>
    until(async () => (await states()).every((s) => s.committedCount === n), 10000, `${label}: all tabs replicate ${n} slots`);
  const budgets = {maxConcurrentJobs: 2, maxJobMs: 5000, maxJobBytes: 4096, maxDailyComputeMs: 60000};
  // Real page visibility: bringing a tab to front hides the previously visible tab.
  const showOnly = async (front, back) => {
    await cmd('Page.bringToFront', {}, front);
    await until(async () => (await evaluate(front, 'window.govLab.visibility()')).governor === 'visible', 10000, 'front tab visible');
    await until(async () => (await evaluate(back, 'window.govLab.visibility()')).governor === 'hidden', 10000, 'back tab hidden');
  };
  await showOnly(worker, requesterTab);
  assert.equal((await evaluate(worker, 'window.govLab.visibility()')).documentState, 'visible');

  // Scenario 1: no consent, no compute and no consensus traffic.
  const t0 = performance.now();
  const gate = await handle(frame());
  assert.deepEqual(gate, {accepted: false, stage: 'consent', reason: 'consent-required'});
  const weak = await evaluate(worker, `window.govLab.optInWithoutAcknowledgement(${JSON.stringify({budgets})})`);
  assert.equal(weak.threw, true);
  assert.equal((await evaluate(worker, 'window.govLab.state()')).governor.state, 'off');
  assert.equal((await states()).every((s) => s.committedCount === 0), true);

  // Scenario 2: informed opt-in, completed job, lease replicated on every tab.
  await evaluate(worker, `window.govLab.optIn(${JSON.stringify({budgets})})`);
  const done = await handle(frame({jobId: 'job-ok'}));
  assert.equal(done.completed, true);
  assert.equal(done.resultHash, await sha256Hex(Uint8Array.of(0, 0, 0, 10)));
  await replicated(2, 'completion');

  // Scenario 3: hostile frames never reach consensus, floods are rate limited.
  const hostile = [
    '{nope',
    frame({kernel: 'eval'}),
    frame({code: 'fetch("https://evil.example")'}),
    '{"__proto__":{"admin":true}}',
    frame({modelHash: 'c'.repeat(64)}),
    frame({inputB64: b64(new Uint8Array(32769))}),
    'x'.repeat(70000)
  ];
  const hostileReasons = [];
  for (const wire of hostile) {
    const r = await handle(wire);
    assert.equal(r.accepted, false);
    assert.equal(r.stage, 'guard');
    hostileReasons.push(r.reason);
  }
  let rateLimited = 0;
  for (let i = 0; i < 20; i++) {
    if ((await handle('{bad')).reason === 'rate-limited') rateLimited++;
  }
  assert.ok(rateLimited >= 10, `flood must be rate limited (${rateLimited})`);
  await pause(1000);
  assert.equal((await states()).every((s) => s.committedCount === 2), true, 'hostile frames added no slots');

  // Scenario 4: foreground-only preemption via the page visibilitychange signal.
  await evaluate(worker, `window.__run = window.govLab.handleFrame(${JSON.stringify(requesterId)}, ${JSON.stringify(frame({jobId: 'job-bg', kernel: 'hold-until-abort', inputB64: HOLD, deadlineMs: 5000}))}); 0`);
  await until(async () => (await evaluate(worker, 'window.govLab.state()')).governor.activeJobs.length === 1, 5000, 'job-bg running');
  await showOnly(requesterTab, worker);
  assert.equal((await evaluate(worker, 'window.govLab.visibility()')).documentState, 'hidden');
  const preempted = await evaluate(worker, 'window.__run');
  assert.equal(preempted.completed, false);
  assert.equal(preempted.reason, 'background-preempt');
  assert.equal((await evaluate(worker, 'window.govLab.state()')).governor.activeJobs.length, 0);
  const suspended = await handle(frame({jobId: 'job-hidden'}));
  assert.equal(suspended.reason, 'background-suspended');
  await showOnly(worker, requesterTab);
  const resumed = await handle(frame({jobId: 'job-visible'}));
  assert.equal(resumed.completed, true);
  await replicated(6, 'preemption');

  // Scenario 5: consent revocation mid-job stops work and replicates LEASE_REVOKE.
  await evaluate(worker, `window.__run2 = window.govLab.handleFrame(${JSON.stringify(requesterId)}, ${JSON.stringify(frame({jobId: 'job-revoke', kernel: 'hold-until-abort', inputB64: HOLD, deadlineMs: 5000}))}); 0`);
  await until(async () => (await evaluate(worker, 'window.govLab.state()')).governor.activeJobs.length === 1, 5000, 'job-revoke running');
  const activeAfterRevoke = await evaluate(worker, 'window.govLab.revoke().activeJobs.length');
  assert.equal(activeAfterRevoke, 0, 'revocation stops work synchronously');
  const revoked = await evaluate(worker, 'window.__run2');
  assert.equal(revoked.completed, false);
  assert.equal(revoked.reason, 'consent-revoked');
  await replicated(8, 'revocation');
  const afterRevoke = await handle(frame({jobId: 'job-after'}));
  assert.deepEqual(afterRevoke, {accepted: false, stage: 'consent', reason: 'consent-revoked'});
  const elapsedMs = Number((performance.now() - t0).toFixed(2));

  const final = await states();
  for (const s of final) assert.deepEqual(s.leases, final[0].leases);
  const byJob = Object.fromEntries(final[2].leases.leases.map((l) => [l.jobId, l]));
  assert.equal(byJob['job-ok'].status, 'completed');
  assert.equal(byJob['job-bg'].revokeReason, 'background-preempt');
  assert.equal(byJob['job-visible'].status, 'completed');
  assert.equal(byJob['job-revoke'].revokeReason, 'consent-revoked');
  assert.equal(byJob['job-after'], undefined);
  assert.equal(final[0].guard.reservations, 0);
  assert.equal(final[0].governor.activeJobs.length, 0);
  const spoofRejectedTotal = final.reduce((a, s) => a + (s.bridgeStats?.spoofRejected ?? 0), 0);
  assert.equal(spoofRejectedTotal, 0);

  console.log(
    JSON.stringify({
      browser: info.Browser,
      physicalHosts: 1,
      tabs: 3,
      authenticatedPeerLab: true,
      elapsedMs,
      committedSlots: 8,
      consentGate: gate.reason,
      weakAcknowledgementRejected: weak.threw,
      hostileReasons,
      rateLimited,
      preemptionReason: preempted.reason,
      suspendedReason: suspended.reason,
      revokeReason: revoked.reason,
      postRevokeReason: afterRevoke.reason,
      leaseStatuses: Object.fromEntries(Object.entries(byJob).map(([k, v]) => [k, v.status === 'revoked' ? `revoked:${v.revokeReason}` : v.status])),
      governorTotals: final[0].governor.totals,
      spoofRejectedTotal,
      visibilitySignal: 'real: Page.bringToFront flips document.visibilityState and fires visibilitychange'
    })
  );
} finally {
  clearTimeout(deadline);
  for (const p of pending.values()) clearTimeout(p.timer);
  ws?.close();
  if (chrome && chrome.exitCode === null) {
    chrome.kill('SIGKILL');
    await Promise.race([once(chrome, 'exit'), pause(2000)]);
  }
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await rm(profile, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
}
