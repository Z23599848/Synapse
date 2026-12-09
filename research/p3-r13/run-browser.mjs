import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import os from 'node:os';

if (process.env.SYNAPSE_GPU_LAB !== '1') {
  console.error('Refusing to launch browser without SYNAPSE_GPU_LAB=1');
  process.exit(2);
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEADLINE_MS = 150000;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8'
};

async function findChrome() {
  const candidates = [
    process.env.CHROME_BIN,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      await fs.access(p);
      return p;
    } catch {
      // continue
    }
  }
  throw new Error(`No Chrome/Chromium binary found in: ${candidates.join(', ')}`);
}

function startStaticServer() {
  const server = http.createServer(async (req, res) => {
    try {
      const reqPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const safePath = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, '');
      const fullPath = path.resolve(ROOT, safePath.startsWith(path.sep) ? `.${safePath}` : safePath);
      if (!fullPath.startsWith(ROOT)) {
        res.writeHead(403).end('Forbidden');
        return;
      }
      const data = await fs.readFile(fullPath);
      const ext = path.extname(fullPath);
      res.writeHead(200, {'Content-Type': MIME[ext] || 'application/octet-stream'});
      res.end(data);
    } catch {
      res.writeHead(404).end('Not found');
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

class CDPClient {
  #ws;
  #nextId = 1;
  #pending = new Map();
  constructor(ws) {
    this.#ws = ws;
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.#pending.has(msg.id)) {
        const {resolve, reject} = this.#pending.get(msg.id);
        this.#pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
    ws.addEventListener('close', () => {
      for (const {reject} of this.#pending.values()) {
        reject(new Error('CDP WebSocket closed'));
      }
      this.#pending.clear();
    });
  }
  cmd(method, params = {}, sessionId = undefined, timeoutMs = 90000) {
    const id = this.#nextId++;
    const payload = sessionId ? {id, method, params, sessionId} : {id, method, params};
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`CDP timeout on ${method} after ${timeoutMs}ms`));
      }, timeoutMs);
      this.#pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        }
      });
      this.#ws.send(JSON.stringify(payload));
    });
  }
  close() {
    this.#ws.close();
  }
}

async function waitCdpWsUrl(stderrStream, timeoutMs = 15000) {
  let buf = '';
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for DevTools WS URL. stderr=${buf}`)), timeoutMs);
    stderrStream.on('data', (chunk) => {
      buf += chunk.toString();
      const match = buf.match(/DevTools listening on (ws:\/\/[^\r\n]+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
  });
}

async function openConnectedCdp(chromePath, profileDir) {
  const proc = spawn(
    chromePath,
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
      `--user-data-dir=${profileDir}`,
      'about:blank'
    ],
    {stdio: ['ignore', 'ignore', 'pipe']}
  );
  const wsUrl = await waitCdpWsUrl(proc.stderr);
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, {once: true});
    ws.addEventListener('error', reject, {once: true});
  });
  return {proc, cdp: new CDPClient(ws)};
}

async function createTab(cdp, url) {
  const {targetId} = await cdp.cmd('Target.createTarget', {url: 'about:blank'});
  const {sessionId} = await cdp.cmd('Target.attachToTarget', {targetId, flatten: true});
  await cdp.cmd('Runtime.enable', {}, sessionId);
  await cdp.cmd('Page.enable', {}, sessionId);
  await cdp.cmd('Page.navigate', {url}, sessionId);
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const ready = await evalTab(cdp, sessionId, 'Boolean(window.__p3r13 && document.readyState === "complete")');
    if (ready) return {targetId, sessionId};
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for __p3r13 on ${url}`);
}

async function evalTab(cdp, sessionId, expression, timeoutMs = 90000) {
  const res = await cdp.cmd(
    'Runtime.evaluate',
    {expression, awaitPromise: true, returnByValue: true},
    sessionId,
    timeoutMs
  );
  if (res.exceptionDetails) {
    throw new Error(
      `Browser exception: ${res.exceptionDetails.exception?.description || JSON.stringify(res.exceptionDetails)}`
    );
  }
  return res.result?.value;
}

async function setupMeshTabs(cdp, pageUrl, clusterId) {
  const tabs = await Promise.all([
    createTab(cdp, pageUrl),
    createTab(cdp, pageUrl),
    createTab(cdp, pageUrl)
  ]);
  const identities = await Promise.all(
    tabs.map((tab) => evalTab(cdp, tab.sessionId, 'window.__p3r13.initIdentity()'))
  );
  const members = identities.map((x) => x.peerId);
  await Promise.all(
    tabs.map((tab) =>
      evalTab(
        cdp,
        tab.sessionId,
        `window.__p3r13.setupCluster({clusterId: ${JSON.stringify(clusterId)}, members: ${JSON.stringify(members)}})`
      )
    )
  );

  for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) {
    const offer = await evalTab(
      cdp,
      tabs[i].sessionId,
      `window.__p3r13.createOffer(${JSON.stringify(members[j])})`
    );
    const answer = await evalTab(
      cdp,
      tabs[j].sessionId,
      `window.__p3r13.acceptOffer(${JSON.stringify(members[i])}, ${JSON.stringify(offer)})`
    );
    await evalTab(
      cdp,
      tabs[i].sessionId,
      `window.__p3r13.acceptAnswer(${JSON.stringify(members[j])}, ${JSON.stringify(answer)})`
    );
    await Promise.all([
      evalTab(cdp, tabs[i].sessionId, `window.__p3r13.waitReadyAndAttach(${JSON.stringify(members[j])})`),
      evalTab(cdp, tabs[j].sessionId, `window.__p3r13.waitReadyAndAttach(${JSON.stringify(members[i])})`)
    ]);
  }
  return {tabs, members};
}

async function waitSnapshotsMatch(cdp, tabs, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  let snapshots;
  while (Date.now() < deadline) {
    snapshots = await Promise.all(tabs.map((t) => evalTab(cdp, t.sessionId, 'window.__p3r13.snapshot()')));
    const s0 = JSON.stringify(snapshots[0]);
    if (s0 === JSON.stringify(snapshots[1]) && s0 === JSON.stringify(snapshots[2])) {
      return snapshots;
    }
    await new Promise((r) => setTimeout(r, 30));
  }
  return snapshots;
}

async function closeTabs(cdp, tabs) {
  for (const t of tabs) {
    try {
      await evalTab(cdp, t.sessionId, 'window.__p3r13.close()', 5000);
      await cdp.cmd('Target.closeTarget', {targetId: t.targetId}, undefined, 5000);
    } catch {
      // ignore
    }
  }
}

async function main() {
  const hardDeadline = setTimeout(() => {
    console.error(`run-browser.mjs exceeded hard deadline (${DEADLINE_MS}ms)`);
    process.exit(1);
  }, DEADLINE_MS);

  const server = await startStaticServer();
  const port = server.address().port;
  const pageUrl = `http://127.0.0.1:${port}/research/p3-r13/peer.html`;
  const chromePath = await findChrome();
  const profileDir = await fs.mkdtemp(path.join(os.tmpdir(), 'synapse-p3-r13-'));

  let proc;
  let cdp;
  try {
    ({proc, cdp} = await openConnectedCdp(chromePath, profileDir));
    const version = await cdp.cmd('Browser.getVersion');

    // Scenario 1: Honest primary + selective spot-check verifier pass
    const s1 = await setupMeshTabs(cdp, pageUrl, 'p3-r13-honest');
    const [hostRes1, primaryRes1, verifierRes1] = await Promise.all([
      evalTab(
        cdp,
        s1.tabs[0].sessionId,
        `window.__p3r13.runHostScenario({jobId: 'job-r13-honest', primaryPeerId: ${JSON.stringify(
          s1.members[1]
        )}, verifierPeerId: ${JSON.stringify(s1.members[2])}})`
      ),
      evalTab(
        cdp,
        s1.tabs[1].sessionId,
        `window.__p3r13.runPrimaryWorker({jobId: 'job-r13-honest', hostPeerId: ${JSON.stringify(
          s1.members[0]
        )}, expectedCount: 3, poisonPos: null})`
      ),
      evalTab(
        cdp,
        s1.tabs[2].sessionId,
        `window.__p3r13.runVerifierWorker({jobId: 'job-r13-honest', hostPeerId: ${JSON.stringify(
          s1.members[0]
        )}, primaryPeerId: ${JSON.stringify(s1.members[1])}, auditExpectedCount: 2, failoverExpectedCount: null})`
      )
    ]);
    const snaps1 = await waitSnapshotsMatch(cdp, s1.tabs);
    await closeTabs(cdp, s1.tabs);

    assert.equal(hostRes1.spotCheck.ok, true);
    assert.deepEqual(hostRes1.spotCheck.mismatchedIndices, []);
    assert.equal(hostRes1.epochUsed, 1);
    assert.equal(hostRes1.quarantineResult, null);
    assert.equal(hostRes1.logitsComparison.passed, true);
    assert.equal(hostRes1.logitsComparison.mismatches, 0);
    assert.equal(hostRes1.logitsComparison.compared, 96);
    assert.ok(hostRes1.logitsComparison.maxAbsoluteError < 1e-4);
    assert.equal(snaps1[0].quarantined.length, 0);
    assert.deepEqual(snaps1[0], snaps1[1]);
    assert.deepEqual(snaps1[0], snaps1[2]);
    assert.equal(hostRes1.gpuStats.activeCount, 0);
    assert.equal(primaryRes1.gpuStats.activeCount, 0);
    assert.equal(verifierRes1.auditResult.gpuStats.activeCount, 0);

    // Scenario 2: Malicious primary (+0.25 at pos=1, idx=0) caught, quarantined via Multi-Paxos, failed over to verifier
    const s2 = await setupMeshTabs(cdp, pageUrl, 'p3-r13-poison');
    const [hostRes2, primaryRes2, verifierRes2] = await Promise.all([
      evalTab(
        cdp,
        s2.tabs[0].sessionId,
        `window.__p3r13.runHostScenario({jobId: 'job-r13-poison', primaryPeerId: ${JSON.stringify(
          s2.members[1]
        )}, verifierPeerId: ${JSON.stringify(s2.members[2])}})`
      ),
      evalTab(
        cdp,
        s2.tabs[1].sessionId,
        `window.__p3r13.runPrimaryWorker({jobId: 'job-r13-poison', hostPeerId: ${JSON.stringify(
          s2.members[0]
        )}, expectedCount: 2, poisonPos: 1, poisonIndex: 0, poisonDelta: 0.25})`
      ),
      evalTab(
        cdp,
        s2.tabs[2].sessionId,
        `window.__p3r13.runVerifierWorker({jobId: 'job-r13-poison', hostPeerId: ${JSON.stringify(
          s2.members[0]
        )}, primaryPeerId: ${JSON.stringify(s2.members[1])}, auditExpectedCount: 2, failoverExpectedCount: 3})`
      )
    ]);
    const snaps2 = await waitSnapshotsMatch(cdp, s2.tabs);
    await closeTabs(cdp, s2.tabs);

    assert.equal(hostRes2.spotCheck.ok, false);
    assert.deepEqual(hostRes2.spotCheck.mismatchedIndices, [0]);
    assert.ok(Math.abs(hostRes2.spotCheck.maxAbsDiff - 0.25) < 1e-4);
    assert.equal(hostRes2.quarantineResult.applied, true);
    assert.equal(hostRes2.quarantineResult.reason, 'quarantined');
    assert.equal(hostRes2.reAcquireAttempt.applied, false);
    assert.equal(hostRes2.reAcquireAttempt.reason, 'worker-quarantined');
    assert.equal(hostRes2.failoverLease.applied, true);
    assert.equal(hostRes2.epochUsed, 2);
    assert.equal(hostRes2.activeWorkerId, s2.members[2]);
    assert.equal(hostRes2.logitsComparison.passed, true);
    assert.equal(hostRes2.logitsComparison.mismatches, 0);
    assert.equal(hostRes2.logitsComparison.compared, 96);
    assert.ok(hostRes2.logitsComparison.maxAbsoluteError < 1e-4);
    assert.equal(snaps2[0].quarantined.length, 1);
    assert.equal(snaps2[0].quarantined[0].workerId, s2.members[1]);
    assert.deepEqual(snaps2[0], snaps2[1]);
    assert.deepEqual(snaps2[0], snaps2[2]);
    assert.equal(hostRes2.gpuStats.activeCount, 0);
    assert.equal(primaryRes2.gpuStats.activeCount, 0);
    assert.equal(verifierRes2.auditResult.gpuStats.activeCount, 0);
    assert.equal(verifierRes2.failoverResult.gpuStats.activeCount, 0);

    console.log(
      JSON.stringify(
        {
          browser: version.product,
          userAgent: version.userAgent,
          adapter: hostRes1.adapterInfo,
          honestSpotCheckPass: {
            epochUsed: hostRes1.epochUsed,
            spotCheck: hostRes1.spotCheck,
            logitsComparison: hostRes1.logitsComparison,
            resultHash: hostRes1.resultHash,
            quarantinedCount: snaps1[0].quarantined.length,
            elapsedMs: {
              host: hostRes1.elapsedMs,
              primary: primaryRes1.elapsedMs,
              verifier: verifierRes1.auditResult.elapsedMs
            },
            activeBuffers: [
              hostRes1.gpuStats.activeCount,
              primaryRes1.gpuStats.activeCount,
              verifierRes1.auditResult.gpuStats.activeCount
            ],
            paxosStats: hostRes1.paxosStats
          },
          maliciousPoisonDetectedAndQuarantined: {
            epochUsed: hostRes2.epochUsed,
            spotCheck: hostRes2.spotCheck,
            quarantineSlot: hostRes2.quarantineResult.slot,
            reAcquireAttempt: {
              applied: hostRes2.reAcquireAttempt.applied,
              reason: hostRes2.reAcquireAttempt.reason
            },
            failoverLeaseReason: hostRes2.failoverLease.reason,
            logitsComparison: hostRes2.logitsComparison,
            resultHash: hostRes2.resultHash,
            quarantinedCount: snaps2[0].quarantined.length,
            elapsedMs: {
              host: hostRes2.elapsedMs,
              maliciousPrimary: primaryRes2.elapsedMs,
              verifierAudit: verifierRes2.auditResult.elapsedMs,
              verifierFailover: verifierRes2.failoverResult.elapsedMs
            },
            activeBuffers: [
              hostRes2.gpuStats.activeCount,
              primaryRes2.gpuStats.activeCount,
              verifierRes2.auditResult.gpuStats.activeCount,
              verifierRes2.failoverResult.gpuStats.activeCount
            ],
            paxosStats: hostRes2.paxosStats
          }
        },
        null,
        2
      )
    );
  } finally {
    clearTimeout(hardDeadline);
    try {
      cdp?.close();
    } catch {
      // ignore
    }
    try {
      proc?.kill();
    } catch {
      // ignore
    }
    await fs.rm(profileDir, {recursive: true, force: true, maxRetries: 5, retryDelay: 200}).catch(() => {});
    server.close();
  }
}

await main();
