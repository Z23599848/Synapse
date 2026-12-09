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
const DEADLINE_MS = 180000;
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
    const ready = await evalTab(cdp, sessionId, 'Boolean(window.__p3r14 && document.readyState === "complete")');
    if (ready) return {targetId, sessionId};
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for __p3r14 on ${url}`);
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
    tabs.map((tab) => evalTab(cdp, tab.sessionId, 'window.__p3r14.initIdentity()'))
  );
  const members = identities.map((x) => x.peerId);
  await Promise.all(
    tabs.map((tab) =>
      evalTab(
        cdp,
        tab.sessionId,
        `window.__p3r14.setupCluster({clusterId: ${JSON.stringify(clusterId)}, members: ${JSON.stringify(members)}})`
      )
    )
  );

  for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) {
    const offer = await evalTab(
      cdp,
      tabs[i].sessionId,
      `window.__p3r14.createOffer(${JSON.stringify(members[j])})`
    );
    const answer = await evalTab(
      cdp,
      tabs[j].sessionId,
      `window.__p3r14.acceptOffer(${JSON.stringify(members[i])}, ${JSON.stringify(offer)})`
    );
    await evalTab(
      cdp,
      tabs[i].sessionId,
      `window.__p3r14.acceptAnswer(${JSON.stringify(members[j])}, ${JSON.stringify(answer)})`
    );
    await Promise.all([
      evalTab(cdp, tabs[i].sessionId, `window.__p3r14.waitReadyAndAttach(${JSON.stringify(members[j])})`),
      evalTab(cdp, tabs[j].sessionId, `window.__p3r14.waitReadyAndAttach(${JSON.stringify(members[i])})`)
    ]);
  }
  return {tabs, members};
}

async function waitSnapshotsMatch(cdp, tabs, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  let snapshots;
  while (Date.now() < deadline) {
    snapshots = await Promise.all(tabs.map((t) => evalTab(cdp, t.sessionId, 'window.__p3r14.snapshot()')));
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
      await evalTab(cdp, t.sessionId, 'window.__p3r14.close()', 5000);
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
  const pageUrl = `http://127.0.0.1:${port}/research/p3-r14/peer.html`;
  const chromePath = await findChrome();
  const profileDir = await fs.mkdtemp(path.join(os.tmpdir(), 'synapse-p3-r14-'));

  let proc;
  let cdp;
  try {
    ({proc, cdp} = await openConnectedCdp(chromePath, profileDir));
    const version = await cdp.cmd('Browser.getVersion');
    const {tabs, members} = await setupMeshTabs(cdp, pageUrl, 'p3-r14-adaptive');
    const [hostPeerId, busyWorkerId, idleWorkerId] = members;

    // 1. Elect Host A Multi-Paxos leader and run monolithic local baseline
    await evalTab(cdp, tabs[0].sessionId, 'window.__p3r14.electLeader()');
    const localRun = await evalTab(cdp, tabs[0].sessionId, 'window.__p3r14.runLocalBaseline()');
    assert.equal(localRun.logitsComparison.passed, true);
    assert.equal(localRun.logitsComparison.mismatches, 0);
    assert.equal(localRun.logitsComparison.compared, 96);
    assert.equal(localRun.gpuStats.activeCount, 0);

    // 2. Measure real PeerLab RTT + WebGPU capabilities on Worker B (foreground-busy) and Worker C (idle)
    const rttB = await evalTab(cdp, tabs[0].sessionId, `window.__p3r14.measurePeerRtt(${JSON.stringify(busyWorkerId)})`);
    const rttC = await evalTab(cdp, tabs[0].sessionId, `window.__p3r14.measurePeerRtt(${JSON.stringify(idleWorkerId)})`);

    const capB = await evalTab(
      cdp,
      tabs[1].sessionId,
      `window.__p3r14.probeWorker({foregroundState: 'foreground-busy', rttMs: ${rttB}})`
    );
    const capC = await evalTab(
      cdp,
      tabs[2].sessionId,
      `window.__p3r14.probeWorker({foregroundState: 'idle', rttMs: ${rttC}})`
    );
    assert.equal(capB.gpuStats.activeCount, 0);
    assert.equal(capC.gpuStats.activeCount, 0);

    // Replicate capability advertisements sequentially via elected Paxos leader
    await evalTab(
      cdp,
      tabs[0].sessionId,
      `window.__p3r14.advertiseWorkerCapability(${JSON.stringify({...capB, epoch: 1})})`
    );
    await evalTab(
      cdp,
      tabs[0].sessionId,
      `window.__p3r14.advertiseWorkerCapability(${JSON.stringify({...capC, epoch: 1})})`
    );
    await waitSnapshotsMatch(cdp, tabs);

    // 3. Constrained placement excludes foreground-busy Worker B and schedules Worker C
    const scheduleRes = await evalTab(
      cdp,
      tabs[0].sessionId,
      `window.__p3r14.runConstrainedPlacementAndLease(${JSON.stringify({
        jobId: 'job-r14-sharded',
        busyWorkerId,
        idleWorkerId,
        localRun
      })})`
    );
    assert.equal(scheduleRes.constrainedDecision.mode, 'layer-sharded');
    assert.equal(scheduleRes.constrainedDecision.reason, 'host-memory-constrained');
    assert.equal(scheduleRes.constrainedDecision.primaryWorkerId, idleWorkerId);
    assert.deepEqual(scheduleRes.constrainedDecision.excluded, [
      {workerId: busyWorkerId, reason: 'foreground-busy'}
    ]);
    assert.equal(scheduleRes.busyAcquireAttempt.applied, false);
    assert.equal(scheduleRes.busyAcquireAttempt.reason, 'worker-foreground-busy');
    assert.equal(scheduleRes.leaseGrant.applied, true);

    // 4. Execute scheduled layer-sharded WebGPU run across Host A + Worker C
    const [shardedRun, workerRes] = await Promise.all([
      evalTab(
        cdp,
        tabs[0].sessionId,
        `window.__p3r14.runHostShardedJob(${JSON.stringify({
          jobId: 'job-r14-sharded',
          workerPeerId: idleWorkerId
        })})`
      ),
      evalTab(
        cdp,
        tabs[2].sessionId,
        `window.__p3r14.runScheduledWorker(${JSON.stringify({
          jobId: 'job-r14-sharded',
          hostPeerId,
          expectedCount: 3
        })})`
      )
    ]);
    assert.equal(shardedRun.logitsComparison.passed, true);
    assert.equal(shardedRun.logitsComparison.mismatches, 0);
    assert.equal(shardedRun.logitsComparison.compared, 96);
    assert.equal(shardedRun.resultHash, localRun.resultHash);
    assert.equal(shardedRun.gpuStats.activeCount, 0);
    assert.equal(workerRes.gpuStats.activeCount, 0);

    // 5. Pause Worker C -> verify fail-closed acquire & constrained infeasible state -> resume & verify AI-003 overhead gate
    await evalTab(
      cdp,
      tabs[0].sessionId,
      `window.__p3r14.setWorkerPaused(${JSON.stringify({
        workerId: idleWorkerId,
        paused: true,
        reason: 'user-paused',
        epoch: 1
      })})`
    );
    const gateRes = await evalTab(
      cdp,
      tabs[0].sessionId,
      `window.__p3r14.verifyPausedBlocksAcquireAndOverheadGate(${JSON.stringify({
        localRun,
        shardedRun,
        pausedWorkerId: idleWorkerId,
        jobSpec: {requiredFullGpuBytes: 262144, requiredWorkerGpuBytes: 131072, seqLen: 8}
      })})`
    );

    const snaps = await waitSnapshotsMatch(cdp, tabs);
    await closeTabs(cdp, tabs);

    assert.equal(gateRes.pausedAcquireAttempt.applied, false);
    assert.equal(gateRes.pausedAcquireAttempt.reason, 'worker-paused');
    assert.equal(gateRes.noEligibleDecision.mode, 'local-only');
    assert.equal(gateRes.noEligibleDecision.feasible, false);
    assert.equal(gateRes.noEligibleDecision.reason, 'host-constrained-no-eligible-workers');
    assert.equal(gateRes.benchmarkSummary.logitsPassedBoth, true);
    assert.equal(gateRes.benchmarkSummary.resultHashMatch, true);
    assert.ok(gateRes.benchmarkSummary.networkBytesTransferred > 0);
    assert.deepEqual(snaps[0], snaps[1]);
    assert.deepEqual(snaps[0], snaps[2]);

    console.log(
      JSON.stringify(
        {
          browser: version.product,
          userAgent: version.userAgent,
          adapter: localRun.adapterInfo,
          measuredPeerRttMs: {[busyWorkerId]: rttB, [idleWorkerId]: rttC},
          localBaseline: {
            totalMs: localRun.totalMs,
            tokenLatenciesMs: localRun.tokenLatenciesMs,
            warmTokenMs: localRun.warmTokenMs,
            logitsComparison: localRun.logitsComparison,
            resultHash: localRun.resultHash,
            activeCount: localRun.gpuStats.activeCount
          },
          workerCapabilities: {
            busyWorker: {foregroundState: capB.foregroundState, measuredTokenMs: capB.measuredTokenMs, rttMs: capB.rttMs},
            idleWorker: {foregroundState: capC.foregroundState, measuredTokenMs: capC.measuredTokenMs, rttMs: capC.rttMs}
          },
          constrainedPlacement: scheduleRes.constrainedDecision,
          busyAcquireAttempt: {
            applied: scheduleRes.busyAcquireAttempt.applied,
            reason: scheduleRes.busyAcquireAttempt.reason
          },
          shardedExecution: {
            totalMs: shardedRun.totalMs,
            tokenLatenciesMs: shardedRun.tokenLatenciesMs,
            warmTokenMs: shardedRun.warmTokenMs,
            hostStageMs: shardedRun.hostStageMs,
            networkBytesTransferred: shardedRun.networkBytesTransferred,
            logitsComparison: shardedRun.logitsComparison,
            resultHash: shardedRun.resultHash,
            activeBuffers: [shardedRun.gpuStats.activeCount, workerRes.gpuStats.activeCount]
          },
          pausedGate: {
            pausedAcquireAttempt: {
              applied: gateRes.pausedAcquireAttempt.applied,
              reason: gateRes.pausedAcquireAttempt.reason
            },
            noEligibleDecisionReason: gateRes.noEligibleDecision.reason,
            noEligibleFeasible: gateRes.noEligibleDecision.feasible
          },
          unconstrainedPlacementDecision: {
            mode: gateRes.unconstrainedDecision.mode,
            reason: gateRes.unconstrainedDecision.reason,
            estimatedLocalTokenMs: gateRes.unconstrainedDecision.estimatedLocalTokenMs,
            estimatedShardedTokenMs: gateRes.unconstrainedDecision.estimatedShardedTokenMs
          },
          benchmarkSummary: gateRes.benchmarkSummary,
          paxosStats: gateRes.paxosStats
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
