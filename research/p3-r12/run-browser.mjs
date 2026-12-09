// Opt-in 3-tab Chromium P3-R12 Paxos-leased fault-tolerant layer-sharded WebGPU over authenticated PeerLab.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {access, mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {once} from 'node:events';

if (process.env.SYNAPSE_GPU_LAB !== '1') {
  throw Error('Explicit opt-in required: SYNAPSE_GPU_LAB=1');
}

const root = resolve(import.meta.dirname, '../..');
const paths = [
  'research/p3-r12/peer.html',
  'research/p3-r12/peer.mjs',
  'research/p3-r12/experiment.mjs',
  'research/p3-r12/leased-shard.mjs',
  'research/p3-r11/shard-protocol.mjs',
  'research/p3-r09/cpu-reference.mjs',
  'research/p3-r08/initialize.mjs',
  'research/p3-r07/controlled-device.mjs',
  'research/p3-r06/gpu-budget.mjs',
  'research/p3-r05/preflight.mjs',
  ...[
    'dense.js',
    'tokenizer.js',
    'safetensors.js',
    'wgsl/base.js',
    'compile.js',
    'wgsl/prune.js',
    'wgsl/coop.js',
    'gguf.js',
    'wgsl/dense.js'
  ].map((p) => 'research/p3-r03/vendor/pooled/engine/' + p),
  'src/identity/identity.mjs',
  'src/transport/session.mjs',
  'src/consensus/ballot.mjs',
  'src/consensus/wire.mjs',
  'src/consensus/storage.mjs',
  'src/consensus/paxos.mjs',
  'src/consensus/peerlab-bridge.mjs',
  'src/consensus/lease-coordinator.mjs'
];
const allowed = new Set(paths.map((p) => '/' + p));

const server = createServer(async (req, res) => {
  if (req.method !== 'GET' || !allowed.has(req.url)) {
    res.writeHead(404);
    res.end();
    return;
  }
  try {
    const bytes = await readFile(join(root, req.url));
    res.writeHead(200, {
      'Content-Type': req.url.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8',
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
assert.ok(exe, 'Chrome/Chromium required');

const profile = await mkdtemp(join(tmpdir(), 'synapse-p3-r12-'));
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
  throw Error('browser experiment deadline exceeded: ' + label);
}

function cmd(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const id = ++serial;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(Error('CDP timeout ' + method));
    }, 60000);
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
  await until(() => evaluate(sessionId, "document.readyState==='complete' && !!window.p3R12"), 15000, 'tab load');
  return sessionId;
}

async function connectAuthenticatedPair(tabA, idA, tabB, idB) {
  const offer = await evaluate(tabA, `window.p3R12.offer(${JSON.stringify(idB)})`);
  const answer = await evaluate(tabB, `window.p3R12.answer(${JSON.stringify(idA)}, ${JSON.stringify(offer)})`);
  await Promise.all([
    evaluate(tabA, `window.p3R12.accept(${JSON.stringify(idB)}, ${JSON.stringify(answer)})`),
    evaluate(tabB, `window.p3R12.waitReady(${JSON.stringify(idA)})`)
  ]);
}

let chromeStderr = '';
const deadline = setTimeout(() => chrome?.kill('SIGKILL'), 120000);

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/research/p3-r12/peer.html';

  chrome = spawn(
    exe,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--disable-background-networking',
      '--no-first-run',
      '--no-default-browser-check',
      '--enable-unsafe-webgpu',
      '--enable-unsafe-swiftshader',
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

  const clusterId = 'p3-r12-leased-cluster';
  const tabs = await Promise.all([openTab(url), openTab(url), openTab(url)]);
  const [tabA, tabB, tabC] = tabs;
  const [idA, idB, idC] = await Promise.all(tabs.map((t) => evaluate(t, 'window.p3R12.createIdentity()')));
  const members = [idA, idB, idC];
  assert.equal(new Set(members).size, 3);

  await Promise.all(
    tabs.map((t) => evaluate(t, `window.p3R12.initCluster(${JSON.stringify({clusterId, members})})`))
  );

  // Full 3-way ECDSA P-256 authenticated PeerLab WebRTC mesh
  await connectAuthenticatedPair(tabA, idA, tabB, idB);
  await connectAuthenticatedPair(tabA, idA, tabC, idC);
  await connectAuthenticatedPair(tabB, idB, tabC, idC);

  await evaluate(tabA, 'window.p3R12.electLeader()');

  const jobId = 'synth-job-1';
  const shardId = 'layer-1';
  const modelHash = 'a'.repeat(64);

  // Check 1: Worker MUST refuse GPU execution when no active Paxos lease is committed
  const unauthorized = await evaluate(
    tabB,
    `window.p3R12.runWorkerUnauthorizedCheck(${JSON.stringify({
      hostPeerId: idA,
      jobId,
      shardId,
      leaseEpoch: 1
    })})`
  );
  assert.equal(unauthorized.status, 'rejected');
  assert.equal(unauthorized.error, 'lease-not-authorized');

  // Check 2: End-to-end mid-generation crash & automatic 2/3 Paxos lease failover + WebGPU recovery
  const [hostOut, primaryOut, backupOut] = await Promise.all([
    evaluate(
      tabA,
      `window.p3R12.runHostFailover(${JSON.stringify({
        jobId,
        shardId,
        primaryWorkerId: idB,
        backupWorkerId: idC,
        modelHash
      })})`
    ),
    evaluate(
      tabB,
      `window.p3R12.runWorker(${JSON.stringify({
        hostPeerId: idA,
        jobId,
        shardId,
        leaseEpoch: 1,
        crashBeforeToken: 1
      })})`
    ),
    evaluate(
      tabC,
      `window.p3R12.runWorker(${JSON.stringify({
        hostPeerId: idA,
        jobId,
        shardId,
        leaseEpoch: 2
      })})`
    )
  ]).catch(async (err) => {
    const diag = await Promise.allSettled(tabs.map((t) => evaluate(t, 'window.p3R12.state()')));
    console.error('P3-R12 failure diagnostics:', JSON.stringify(diag.map((d) => d.value ?? d.reason?.message)));
    throw err;
  });

  assert.equal(primaryOut.status, 'crashed-simulated');
  assert.equal(primaryOut.processed, 1);
  assert.equal(primaryOut.statsAfterClose.activeCount, 0);

  assert.equal(backupOut.status, 'passed');
  assert.equal(backupOut.leaseEpoch, 2);
  assert.equal(backupOut.processed, 3);
  assert.equal(backupOut.adapter.isFallbackAdapter, true);
  assert.equal(backupOut.statsAfterClose.activeCount, 0);

  assert.equal(hostOut.status, 'passed');
  assert.equal(hostOut.adapter.isFallbackAdapter, true);
  assert.equal(hostOut.failedAttempt.workerId, idB);
  assert.equal(hostOut.failedAttempt.leaseEpoch, 1);
  assert.equal(hostOut.failedAttempt.tokensCompletedBeforeFailure, 1);
  assert.equal(hostOut.comparison.compared, 96);
  assert.equal(hostOut.comparison.passed, true);
  assert.equal(hostOut.completedLease.status, 'completed');
  assert.equal(hostOut.completedLease.epoch, 2);
  assert.equal(hostOut.completedLease.owner, idC);
  assert.equal(hostOut.completedLease.resultHash, hostOut.resultHash);
  assert.equal(hostOut.statsAfterClose.activeCount, 0);

  // Verify surviving 2/3 quorum tabs agree bit-for-bit on replicated lease state
  await until(async () => {
    const [sa, sc] = await Promise.all([tabA, tabC].map((t) => evaluate(t, 'window.p3R12.state()')));
    return sa.leases.leases[0]?.status === 'completed' && sc.leases.leases[0]?.status === 'completed';
  }, 5000, 'surviving quorum agrees on completed lease');
  const [stateA, stateC] = await Promise.all([tabA, tabC].map((t) => evaluate(t, 'window.p3R12.state()')));
  assert.deepEqual(stateA.leases, stateC.leases);

  console.log(
    JSON.stringify({
      browser: info.Browser,
      physicalHosts: 1,
      tabs: 3,
      authenticatedPeerLab: true,
      unauthorizedRefusal: unauthorized,
      host: {
        status: hostOut.status,
        adapter: hostOut.adapter,
        failedAttempt: hostOut.failedAttempt,
        recoveryElapsedMs: hostOut.recoveryElapsedMs,
        recoveredLatenciesMs: hostOut.recoveredLatenciesMs,
        comparison: hostOut.comparison,
        resultHash: hostOut.resultHash,
        completedLeaseStatus: hostOut.completedLease.status,
        completedLeaseEpoch: hostOut.completedLease.epoch,
        activeCountAfterClose: hostOut.statsAfterClose.activeCount
      },
      primaryWorker: {
        status: primaryOut.status,
        processedBeforeCrash: primaryOut.processed,
        activeCountAfterClose: primaryOut.statsAfterClose.activeCount
      },
      backupWorker: {
        status: backupOut.status,
        leaseEpoch: backupOut.leaseEpoch,
        processed: backupOut.processed,
        adapter: backupOut.adapter,
        activeCountAfterClose: backupOut.statsAfterClose.activeCount
      },
      quorumLeaseCount: stateA.leases.committedCount,
      spoofRejectedTotal: stateA.muxStats.spoofRejected + stateC.muxStats.spoofRejected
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
