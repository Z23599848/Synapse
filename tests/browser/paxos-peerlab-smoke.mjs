// Real 3-tab headless Chromium authenticated PeerLab + Multi-Paxos + IndexedDB durability + lease failover test.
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
  '/lab/paxos-peerlab/index.html',
  '/lab/paxos-peerlab/app.mjs',
  '/src/identity/identity.mjs',
  '/src/transport/session.mjs',
  '/src/consensus/ballot.mjs',
  '/src/consensus/wire.mjs',
  '/src/consensus/storage.mjs',
  '/src/consensus/paxos.mjs',
  '/src/consensus/peerlab-bridge.mjs',
  '/src/consensus/lease-coordinator.mjs'
]);

const server = createServer(async (req, res) => {
  const path = req.url === '/lab/paxos-peerlab/' ? '/lab/paxos-peerlab/index.html' : req.url;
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

const profile = await mkdtemp(join(tmpdir(), 'synapse-paxos-peerlab-'));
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
  await until(() => evaluate(sessionId, "document.readyState==='complete' && !!window.paxosPeerLab"), 15000, 'tab load');
  return sessionId;
}

async function connectAuthenticatedPair(tabA, idA, tabB, idB) {
  const offer = await evaluate(tabA, `window.paxosPeerLab.offer(${JSON.stringify(idB)})`);
  const answer = await evaluate(tabB, `window.paxosPeerLab.answer(${JSON.stringify(idA)}, ${JSON.stringify(offer)})`);
  await Promise.all([
    evaluate(tabA, `window.paxosPeerLab.accept(${JSON.stringify(idB)}, ${JSON.stringify(answer)})`),
    evaluate(tabB, `window.paxosPeerLab.waitReady(${JSON.stringify(idA)})`)
  ]);
}

let chromeStderr = '';
const deadline = setTimeout(() => chrome?.kill('SIGKILL'), 90000);

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/lab/paxos-peerlab/index.html';

  chrome = spawn(
    exe,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--disable-background-networking',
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

  const clusterId = 'peerlab-paxos-01';
  const tabs = await Promise.all([openTab(url), openTab(url), openTab(url)]);
  const [tabA, tabB, tabC] = tabs;
  const [idA, idB, idC] = await Promise.all(tabs.map((t) => evaluate(t, 'window.paxosPeerLab.createIdentity()')));
  const members = [idA, idB, idC];
  assert.equal(new Set(members).size, 3);

  const scopes = ['peer-a', 'peer-b', 'peer-c'];
  await Promise.all(
    tabs.map((t, idx) =>
      evaluate(t, `window.paxosPeerLab.initCluster(${JSON.stringify({clusterId, members, scope: scopes[idx]})})`)
    )
  );

  // Full 3-way P-256 authenticated PeerLab WebRTC mesh
  await connectAuthenticatedPair(tabA, idA, tabB, idB);
  await connectAuthenticatedPair(tabA, idA, tabC, idC);
  await connectAuthenticatedPair(tabB, idB, tabC, idC);

  const modelHash = '1'.repeat(64);
  const resultHash = '2'.repeat(64);

  // Scenario 1: Authenticated PeerLab lease acquisition + mutual exclusion conflict
  const t0 = performance.now();
  await evaluate(tabA, 'window.paxosPeerLab.electLeader()');
  const acq1 = await evaluate(
    tabA,
    `window.paxosPeerLab.acquireLease(${JSON.stringify({
      jobId: 'job-1',
      shardId: 'layer-1',
      workerId: idC,
      leaseEpoch: 1,
      modelHash,
      ttlMs: 5000,
      issuedAt: 1000
    })})`
  );
  assert.equal(acq1.applied, true);
  assert.equal(acq1.lease.owner, idC);

  const conflict = await evaluate(
    tabA,
    `window.paxosPeerLab.acquireLease(${JSON.stringify({
      jobId: 'job-1',
      shardId: 'layer-1',
      workerId: idB,
      leaseEpoch: 2,
      modelHash,
      ttlMs: 5000,
      issuedAt: 2000
    })})`
  );
  assert.equal(conflict.applied, false);
  assert.equal(conflict.reason, 'lease-active-conflict');

  await until(async () => {
    const states = await Promise.all(tabs.map((t) => evaluate(t, 'window.paxosPeerLab.state()')));
    return states.every((s) => s.leases.committedCount === 2);
  }, 10000, 'all 3 authenticated peers replicate 2 lease slots');
  const scenario1Ms = Number((performance.now() - t0).toFixed(2));

  // Scenario 2: Leader crash (tabA disconnects) -> peer-b failover, revoke C, reassign & complete on 2/3 quorum
  const t1 = performance.now();
  await evaluate(tabA, 'window.paxosPeerLab.disconnectAll()');
  await pause(150);

  const rev = await evaluate(
    tabB,
    `window.paxosPeerLab.revokeLease(${JSON.stringify({
      jobId: 'job-1',
      shardId: 'layer-1',
      workerId: idC,
      leaseEpoch: 1,
      reason: 'leader-failover'
    })})`
  );
  assert.equal(rev.applied, true);
  assert.equal(rev.lease.status, 'revoked');

  const acq2 = await evaluate(
    tabB,
    `window.paxosPeerLab.acquireLease(${JSON.stringify({
      jobId: 'job-1',
      shardId: 'layer-1',
      workerId: idB,
      leaseEpoch: 2,
      modelHash,
      ttlMs: 5000,
      issuedAt: 2500
    })})`
  );
  assert.equal(acq2.applied, true);
  assert.equal(acq2.reason, 'reassigned');

  const comp = await evaluate(
    tabB,
    `window.paxosPeerLab.completeLease(${JSON.stringify({
      jobId: 'job-1',
      shardId: 'layer-1',
      workerId: idB,
      leaseEpoch: 2,
      resultHash
    })})`
  );
  assert.equal(comp.applied, true);
  assert.equal(comp.lease.status, 'completed');
  assert.equal(comp.lease.resultHash, resultHash);

  await until(async () => {
    const [sb, sc] = await Promise.all([tabB, tabC].map((t) => evaluate(t, 'window.paxosPeerLab.state()')));
    return sb.leases.committedCount === 5 && sc.leases.committedCount === 5;
  }, 10000, 'surviving authenticated peers replicate all 5 lease slots');
  const scenario2Ms = Number((performance.now() - t1).toFixed(2));
  const [stateB, stateC] = await Promise.all([tabB, tabC].map((t) => evaluate(t, 'window.paxosPeerLab.state()')));
  assert.deepEqual(stateB.leases, stateC.leases);

  // Scenario 3: Flush strict IndexedDB persistence on Tab C, perform full browser reload, verify durable ballots/slots
  await evaluate(tabC, 'window.paxosPeerLab.flushPersist()');
  await cmd('Page.reload', {ignoreCache: true}, tabC);
  await until(() => evaluate(tabC, "document.readyState==='complete' && !!window.paxosPeerLab"), 15000, 'tabC reload');
  const idbAudit = await evaluate(
    tabC,
    `window.paxosPeerLab.inspectPersistedAfterReload(${JSON.stringify({
      clusterId,
      nodeId: idC,
      members,
      scope: 'peer-c'
    })})`
  );
  assert.ok(idbAudit.leaderPromise.ballot.round >= 2, 'persisted leaderPromise round must be >= 2 after failover');
  assert.equal(idbAudit.acceptedCount, 5);
  assert.deepEqual(idbAudit.acceptedSlots, [0, 1, 2, 3, 4]);
  assert.equal(idbAudit.stalePreparePromised, false);
  assert.equal(idbAudit.nackEmitted, true);

  console.log(
    JSON.stringify({
      browser: info.Browser,
      physicalHosts: 1,
      tabs: 3,
      authenticatedPeerLab: true,
      scenarios: {
        authenticatedLeaseQuorum: {
          status: 'passed',
          elapsedMs: scenario1Ms,
          committedSlots: 2,
          conflictRejected: conflict.reason
        },
        failoverAndReassign2of3: {
          status: 'passed',
          elapsedMs: scenario2Ms,
          committedSlots: 5,
          finalLeaseStatus: comp.lease.status,
          spoofRejectedTotal: stateB.bridgeStats.spoofRejected + stateC.bridgeStats.spoofRejected
        },
        indexedDbReloadDurability: {
          status: 'passed',
          persistedRound: idbAudit.leaderPromise.ballot.round,
          acceptedCount: idbAudit.acceptedCount,
          stalePreparePromised: idbAudit.stalePreparePromised,
          nackEmitted: idbAudit.nackEmitted
        }
      }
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
