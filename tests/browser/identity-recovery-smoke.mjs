// Real 3-tab headless Chromium authenticated PeerLab + Multi-Paxos + IndexedDB M-of-N guardian recovery, device revocation & collision test.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {access, mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {once} from 'node:events';
import {performance} from 'node:perf_hooks';
import {createIdentity, digest, randomNonce} from '../../src/identity/identity.mjs';
import {signDeviceRevocation, signGuardianPolicy} from '../../src/identity/paxos-recovery.mjs';

const root = resolve(import.meta.dirname, '../..');
const routes = new Set([
  '/lab/identity-recovery/index.html',
  '/lab/identity-recovery/app.mjs',
  '/src/identity/identity.mjs',
  '/src/identity/paxos-recovery.mjs',
  '/src/discovery/contacts.mjs',
  '/src/transport/session.mjs',
  '/src/consensus/ballot.mjs',
  '/src/consensus/wire.mjs',
  '/src/consensus/storage.mjs',
  '/src/consensus/paxos.mjs',
  '/src/consensus/peerlab-bridge.mjs'
]);

const server = createServer(async (req, res) => {
  const path = req.url === '/lab/identity-recovery/' ? '/lab/identity-recovery/index.html' : req.url;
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

const profile = await mkdtemp(join(tmpdir(), 'synapse-id-recovery-'));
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
  await until(() => evaluate(sessionId, "document.readyState==='complete' && !!window.idRecoveryLab"), 15000, 'tab load');
  return sessionId;
}

async function connectAuthenticatedPair(tabA, idA, tabB, idB) {
  const offer = await evaluate(tabA, `window.idRecoveryLab.offer(${JSON.stringify(idB)})`);
  const answer = await evaluate(tabB, `window.idRecoveryLab.answer(${JSON.stringify(idA)}, ${JSON.stringify(offer)})`);
  await Promise.all([
    evaluate(tabA, `window.idRecoveryLab.accept(${JSON.stringify(idB)}, ${JSON.stringify(answer)})`),
    evaluate(tabB, `window.idRecoveryLab.waitReady(${JSON.stringify(idA)})`)
  ]);
}

let chromeStderr = '';
const deadline = setTimeout(() => chrome?.kill('SIGKILL'), 90000);

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/lab/identity-recovery/index.html';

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

  const clusterId = 'id002-browser-01';
  const networkId = await digest(new TextEncoder().encode('synapse-id002-browser-mesh'));
  const tabs = await Promise.all([openTab(url), openTab(url), openTab(url)]);
  const [tab0, tab1, tab2] = tabs;
  const members = await Promise.all(tabs.map((t) => evaluate(t, 'window.idRecoveryLab.createIdentity()')));
  const [g0, g1, g2] = members;
  assert.equal(new Set(members).size, 3);

  await Promise.all(
    tabs.map((t, idx) =>
      evaluate(
        t,
        `window.idRecoveryLab.initCluster(${JSON.stringify({clusterId, networkId, members, scope: `guardian-${idx}`})})`
      )
    )
  );

  // Full 3-way P-256 authenticated PeerLab WebRTC mesh
  await connectAuthenticatedPair(tab0, g0, tab1, g1);
  await connectAuthenticatedPair(tab0, g0, tab2, g2);
  await connectAuthenticatedPair(tab1, g1, tab2, g2);

  const [aliceOld, aliceNew, lostDevice, rival] = await Promise.all([
    createIdentity(),
    createIdentity(),
    createIdentity(),
    createIdentity()
  ]);
  const policy = await signGuardianPolicy(aliceOld, {guardians: members, threshold: 2, seq: 1});
  const rev = await signDeviceRevocation(aliceOld, {devicePeerId: lostDevice.peerId, reason: 'device-lost', seq: 1});
  const rNonce = randomNonce();

  const t0 = performance.now();
  await evaluate(tab0, 'window.idRecoveryLab.electLeader()');

  const polRes = await evaluate(tab0, `window.idRecoveryLab.setGuardianPolicy(${JSON.stringify(policy)})`);
  assert.equal(polRes.applied, true);
  assert.equal(polRes.reason, 'policy-set');

  const claimRes = await evaluate(
    tab0,
    `window.idRecoveryLab.claimName(${JSON.stringify({name: 'alice', rootPeerId: aliceOld.peerId, seq: 1})})`
  );
  assert.equal(claimRes.applied, true);
  assert.equal(claimRes.reason, 'name-claimed');

  const colRes = await evaluate(
    tab0,
    `window.idRecoveryLab.claimName(${JSON.stringify({name: 'alice', rootPeerId: rival.peerId, seq: 1})})`
  );
  assert.equal(colRes.applied, false);
  assert.equal(colRes.reason, 'name-collision');
  assert.equal(colRes.disambiguatedHandle, `alice#${rival.peerId.slice(0, 6)}`);

  const revRes = await evaluate(tab0, `window.idRecoveryLab.revokeDevice(${JSON.stringify(rev)})`);
  assert.equal(revRes.applied, true);
  assert.equal(revRes.reason, 'device-revoked');

  const att0 = await evaluate(
    tab0,
    `window.idRecoveryLab.signAttestation(${JSON.stringify({
      oldRootPeerId: aliceOld.peerId,
      newRootPeerId: aliceNew.peerId,
      newRootSpki: aliceNew.spki,
      recoveryNonce: rNonce
    })})`
  );
  const sub0 = await evaluate(tab0, `window.idRecoveryLab.submitRecoveryAttestation(${JSON.stringify(att0)})`);
  assert.equal(sub0.applied, true);
  assert.equal(sub0.reason, 'attestation-recorded');
  assert.equal(sub0.attestationCount, 1);

  const midResolve = await evaluate(tab0, `window.idRecoveryLab.resolveRoot(${JSON.stringify(aliceOld.peerId)})`);
  assert.equal(midResolve.revoked, false);

  const att1 = await evaluate(
    tab1,
    `window.idRecoveryLab.signAttestation(${JSON.stringify({
      oldRootPeerId: aliceOld.peerId,
      newRootPeerId: aliceNew.peerId,
      newRootSpki: aliceNew.spki,
      recoveryNonce: rNonce
    })})`
  );
  const sub1 = await evaluate(tab0, `window.idRecoveryLab.submitRecoveryAttestation(${JSON.stringify(att1)})`);
  assert.equal(sub1.applied, true);
  assert.equal(sub1.reason, 'recovery-completed');
  assert.equal(sub1.attestationCount, 2);
  assert.deepEqual(sub1.migratedNames, ['alice']);

  const blockedOld = await evaluate(
    tab0,
    `window.idRecoveryLab.claimName(${JSON.stringify({name: 'alice-second', rootPeerId: aliceOld.peerId, seq: 1})})`
  );
  assert.equal(blockedOld.applied, false);
  assert.equal(blockedOld.reason, 'root-revoked');

  await until(async () => {
    const states = await Promise.all(tabs.map((t) => evaluate(t, 'window.idRecoveryLab.state()')));
    return states.every((s) => s.committedCount === 7);
  }, 10000, 'all 3 guardian tabs replicate 7 slots');
  const elapsedMs = Number((performance.now() - t0).toFixed(2));

  const states = await Promise.all(tabs.map((t) => evaluate(t, 'window.idRecoveryLab.state()')));
  assert.deepEqual(states[0].snapshot, states[1].snapshot);
  assert.deepEqual(states[0].snapshot, states[2].snapshot);

  const resolvedRoot = await evaluate(tab2, `window.idRecoveryLab.resolveRoot(${JSON.stringify(aliceOld.peerId)})`);
  assert.equal(resolvedRoot.currentRoot, aliceNew.peerId);
  assert.equal(resolvedRoot.revoked, true);

  const deviceRevoked = await evaluate(
    tab2,
    `window.idRecoveryLab.isDeviceRevoked(${JSON.stringify(aliceOld.peerId)}, ${JSON.stringify(lostDevice.peerId)})`
  );
  assert.equal(deviceRevoked, true);

  const resolvedName = await evaluate(tab2, `window.idRecoveryLab.resolveName('alice')`);
  assert.equal(resolvedName.owner, aliceNew.peerId);
  assert.equal(resolvedName.status, 'claimed-with-collisions');
  assert.equal(resolvedName.collisions.length, 1);

  const spoofRejectedTotal = states.reduce((acc, s) => acc + (s.bridgeStats?.spoofRejected ?? 0), 0);
  assert.equal(spoofRejectedTotal, 0);

  // Flush IndexedDB on tab2, reload page, and verify durable Paxos slots
  await evaluate(tab2, 'window.idRecoveryLab.flushPersist()');
  await cmd('Page.reload', {ignoreCache: true}, tab2);
  await until(() => evaluate(tab2, "document.readyState==='complete' && !!window.idRecoveryLab"), 15000, 'tab2 reload');
  const idbAudit = await evaluate(tab2, `window.idRecoveryLab.inspectPersistedAfterReload(${JSON.stringify({scope: 'guardian-2'})})`);
  assert.equal(idbAudit.acceptedCount, 7);
  assert.deepEqual(idbAudit.acceptedSlots, [0, 1, 2, 3, 4, 5, 6]);
  assert.ok(idbAudit.leaderPromise.ballot.round >= 1);

  console.log(
    JSON.stringify({
      browser: info.Browser,
      physicalHosts: 1,
      tabs: 3,
      authenticatedPeerLab: true,
      elapsedMs,
      committedSlots: 7,
      acceptedCount: idbAudit.acceptedCount,
      persistedRound: idbAudit.leaderPromise.ballot.round,
      spoofRejectedTotal,
      collisionReason: colRes.reason,
      recoveryReason: sub1.reason,
      migratedNames: sub1.migratedNames,
      revokedRootBlockedReason: blockedOld.reason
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
