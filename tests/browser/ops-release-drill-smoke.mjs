// Real 3-tab headless Chromium operator-shutdown survival, incident freeze, rollback, and patch verification drill.
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import os from 'node:os';
import {createIdentity, digest} from '../../src/identity/identity.mjs';
import {createRelease} from '../../src/distribution/release.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEADLINE_MS = 120000;

const ALLOWLIST = new Set([
  '/lab/ops-release-drill/',
  '/lab/ops-release-drill/index.html',
  '/lab/ops-release-drill/app.mjs',
  '/src/identity/identity.mjs',
  '/src/discovery/contacts.mjs',
  '/src/transport/session.mjs',
  '/src/consensus/ballot.mjs',
  '/src/consensus/wire.mjs',
  '/src/consensus/storage.mjs',
  '/src/consensus/paxos.mjs',
  '/src/consensus/peerlab-bridge.mjs',
  '/src/distribution/release.mjs',
  '/src/distribution/paxos-releases.mjs'
]);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8'
};

async function findChrome() {
  const candidates = [
    process.env.CHROME_BIN,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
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
    const reqPath = (req.url || '/').split('?')[0];
    const resolved = reqPath === '/lab/ops-release-drill/' ? '/lab/ops-release-drill/index.html' : reqPath;
    if (req.method !== 'GET' || !ALLOWLIST.has(resolved)) {
      res.writeHead(404).end();
      return;
    }
    try {
      const fullPath = path.join(ROOT, resolved);
      const data = await fs.readFile(fullPath);
      const ext = path.extname(fullPath);
      res.writeHead(200, {'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-store'});
      res.end(data);
    } catch {
      res.writeHead(500).end();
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
  cmd(method, params = {}, sessionId = undefined, timeoutMs = 45000) {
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

async function evalTab(cdp, sessionId, expression, timeoutMs = 45000) {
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

async function createTab(cdp, url) {
  const {targetId} = await cdp.cmd('Target.createTarget', {url: 'about:blank'});
  const {sessionId} = await cdp.cmd('Target.attachToTarget', {targetId, flatten: true});
  await cdp.cmd('Runtime.enable', {}, sessionId);
  await cdp.cmd('Page.enable', {}, sessionId);
  await cdp.cmd('Page.navigate', {url}, sessionId);
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const ok = await evalTab(cdp, sessionId, 'Boolean(window.__opsLab && document.readyState === "complete")');
    if (ok) return {targetId, sessionId};
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('Timed out waiting for __opsLab');
}

async function connectPair(cdp, tabA, peerIdA, tabB, peerIdB) {
  const offer = await evalTab(cdp, tabA.sessionId, `window.__opsLab.createOffer(${JSON.stringify(peerIdB)})`);
  const answer = await evalTab(
    cdp,
    tabB.sessionId,
    `window.__opsLab.acceptOffer(${JSON.stringify(peerIdA)}, ${JSON.stringify(offer)})`
  );
  await evalTab(cdp, tabA.sessionId, `window.__opsLab.acceptAnswer(${JSON.stringify(peerIdB)}, ${JSON.stringify(answer)})`);
  await Promise.all([
    evalTab(cdp, tabA.sessionId, `window.__opsLab.waitReadyAndAttach(${JSON.stringify(peerIdB)})`),
    evalTab(cdp, tabB.sessionId, `window.__opsLab.waitReadyAndAttach(${JSON.stringify(peerIdA)})`)
  ]);
}

async function waitGovernorMatch(cdp, tabs, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  let snaps;
  while (Date.now() < deadline) {
    snaps = await Promise.all(tabs.map((t) => evalTab(cdp, t.sessionId, 'window.__opsLab.snapshot()')));
    const g0 = JSON.stringify(snaps[0].governor);
    if (tabs.every((_, i) => JSON.stringify(snaps[i].governor) === g0)) {
      return snaps;
    }
    await new Promise((r) => setTimeout(r, 30));
  }
  return snaps;
}

async function main() {
  const hardDeadline = setTimeout(() => {
    console.error(`ops-release-drill-smoke exceeded hard deadline (${DEADLINE_MS}ms)`);
    process.exit(1);
  }, DEADLINE_MS);

  // Offline release signing authority (never exposed to browser tabs!)
  const releaseAuthority = await createIdentity();
  const networkId = await digest(new TextEncoder().encode('synapse-p5-ops-drill-v1'));
  const v1 = await createRelease(releaseAuthority, {
    networkId,
    protocol: 1,
    sequence: 1,
    files: new Map([['app.mjs', 'export const release = "v1-stable";\n']])
  });
  const v2 = await createRelease(releaseAuthority, {
    networkId,
    protocol: 2,
    sequence: 2,
    files: new Map([['app.mjs', 'export const release = "v2-regression";\n']])
  });
  const v3 = await createRelease(releaseAuthority, {
    networkId,
    protocol: 2,
    sequence: 3,
    files: new Map([['app.mjs', 'export const release = "v3-patched";\n']])
  });

  const server = await startStaticServer();
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}/lab/ops-release-drill/`;
  const chromePath = await findChrome();
  const profileDir = await fs.mkdtemp(path.join(os.tmpdir(), 'synapse-p5-ops-'));

  let proc;
  let cdp;
  try {
    ({proc, cdp} = await openConnectedCdp(chromePath, profileDir));
    const version = await cdp.cmd('Browser.getVersion');
    const roles = ['operator', 'community-1', 'community-2'];
    const tabs = await Promise.all(roles.map((r) => createTab(cdp, `${baseUrl}?role=${r}`)));

    const ids = await Promise.all(tabs.map((tab) => evalTab(cdp, tab.sessionId, 'window.__opsLab.initIdentity()')));
    const members = ids.map((x) => x.peerId);
    const clusterId = 'p5-ops-release-drill';

    await Promise.all(
      tabs.map((tab, i) =>
        evalTab(
          cdp,
          tab.sessionId,
          `window.__opsLab.setupCluster(${JSON.stringify({
            clusterId,
            members,
            scope: roles[i],
            networkId,
            signer: releaseAuthority.peerId
          })})`
        )
      )
    );

    for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) {
      await connectPair(cdp, tabs[i], members[i], tabs[j], members[j]);
    }

    // 1. Operator leads and publishes v1 (seq 1) and buggy v2 (seq 2)
    await evalTab(cdp, tabs[0].sessionId, 'window.__opsLab.electLeader()');
    const pub1 = await evalTab(
      cdp,
      tabs[0].sessionId,
      `window.__opsLab.publishRelease(${JSON.stringify({
        protocol: 1,
        minCompatibleProtocol: 1,
        sequence: 1,
        manifestId: v1.manifestId,
        notes: 'v1-baseline'
      })})`
    );
    assert.equal(pub1.applied, true);
    const pub2 = await evalTab(
      cdp,
      tabs[0].sessionId,
      `window.__opsLab.publishRelease(${JSON.stringify({
        protocol: 2,
        minCompatibleProtocol: 1,
        sequence: 2,
        manifestId: v2.manifestId,
        notes: 'v2-buggy-candidate'
      })})`
    );
    assert.equal(pub2.applied, true);
    await waitGovernorMatch(cdp, tabs);

    const v2PreCheck = await evalTab(
      cdp,
      tabs[1].sessionId,
      `window.__opsLab.verifyActiveBundle(${JSON.stringify(v2.wire)})`
    );
    assert.equal(v2PreCheck.verified, true);
    assert.equal(v2PreCheck.sequence, 2);

    // 2. GOV-001 Operator shutdown: Operator closes PeerLab & Chrome terminates Tab 0 completely!
    await evalTab(cdp, tabs[0].sessionId, 'window.__opsLab.close()');
    await cdp.cmd('Target.closeTarget', {targetId: tabs[0].targetId});
    const survivingTabs = [tabs[1], tabs[2]];

    // 3. Community surviving 2/3 quorum elects Tab 1 leader, freezes incident revoking v2, and rolls back to v1
    await evalTab(cdp, survivingTabs[0].sessionId, 'window.__opsLab.electLeader()');
    const frz = await evalTab(
      cdp,
      survivingTabs[0].sessionId,
      `window.__opsLab.freezeIncident(${JSON.stringify({
        incidentId: 'INC-2026-OPS-01',
        severity: 'critical',
        revokedSequence: 2,
        reason: 'critical-regression-in-v2'
      })})`
    );
    assert.equal(frz.applied, true);
    assert.equal(frz.reason, 'incident-frozen');

    const blockedPublishDuringFreeze = await evalTab(
      cdp,
      survivingTabs[0].sessionId,
      `window.__opsLab.publishRelease(${JSON.stringify({
        protocol: 2,
        minCompatibleProtocol: 2,
        sequence: 3,
        manifestId: v3.manifestId,
        notes: 'blocked-while-frozen'
      })})`
    );
    assert.equal(blockedPublishDuringFreeze.applied, false);
    assert.equal(blockedPublishDuringFreeze.reason, 'release-frozen-incident');

    const rb = await evalTab(
      cdp,
      survivingTabs[0].sessionId,
      `window.__opsLab.rollbackRelease(${JSON.stringify({
        incidentId: 'INC-2026-OPS-01',
        targetSequence: 1,
        targetManifestId: v1.manifestId,
        reason: 'rollback-to-v1-stable'
      })})`
    );
    assert.equal(rb.applied, true);
    assert.equal(rb.activeSequence, 1);

    await waitGovernorMatch(cdp, survivingTabs);

    const v1AfterRollback = await Promise.all(
      survivingTabs.map((t) => evalTab(cdp, t.sessionId, `window.__opsLab.verifyActiveBundle(${JSON.stringify(v1.wire)})`))
    );
    const v2RejectedAfterRollback = await Promise.all(
      survivingTabs.map((t) => evalTab(cdp, t.sessionId, `window.__opsLab.verifyActiveBundle(${JSON.stringify(v2.wire)})`))
    );
    assert.equal(v1AfterRollback.every((x) => x.verified && x.sequence === 1), true);
    assert.equal(v2RejectedAfterRollback.every((x) => !x.verified), true);

    // 4. Resolve incident & publish patched v3 (protocol 2, minCompatibleProtocol 2)
    const rslv = await evalTab(
      cdp,
      survivingTabs[0].sessionId,
      `window.__opsLab.resolveIncident(${JSON.stringify({
        incidentId: 'INC-2026-OPS-01',
        resolution: 'patched-in-v3'
      })})`
    );
    assert.equal(rslv.applied, true);

    const pub3 = await evalTab(
      cdp,
      survivingTabs[0].sessionId,
      `window.__opsLab.publishRelease(${JSON.stringify({
        protocol: 2,
        minCompatibleProtocol: 2,
        sequence: 3,
        manifestId: v3.manifestId,
        notes: 'v3-patched'
      })})`
    );
    assert.equal(pub3.applied, true);

    const converged = await waitGovernorMatch(cdp, survivingTabs);
    const v3Verified = await Promise.all(
      survivingTabs.map((t) => evalTab(cdp, t.sessionId, `window.__opsLab.verifyActiveBundle(${JSON.stringify(v3.wire)})`))
    );
    const v1RejectedAfterUpgrade = await Promise.all(
      survivingTabs.map((t) => evalTab(cdp, t.sessionId, `window.__opsLab.verifyActiveBundle(${JSON.stringify(v1.wire)})`))
    );
    const compatP1 = await evalTab(cdp, survivingTabs[1].sessionId, 'window.__opsLab.checkProtocolCompatibility(1)');
    const compatP2 = await evalTab(cdp, survivingTabs[1].sessionId, 'window.__opsLab.checkProtocolCompatibility(2)');

    assert.equal(v3Verified.every((x) => x.verified && x.sequence === 3), true);
    assert.equal(v1RejectedAfterUpgrade.every((x) => !x.verified), true);
    assert.equal(compatP1.compatible, false);
    assert.equal(compatP2.compatible, true);
    assert.deepEqual(converged[0].governor, converged[1].governor);

    for (const t of survivingTabs) {
      await evalTab(cdp, t.sessionId, 'window.__opsLab.close()');
    }

    console.log(
      JSON.stringify(
        {
          browser: version.product,
          userAgent: version.userAgent,
          operatorTerminated: true,
          survivingQuorumSize: survivingTabs.length,
          v2VerifiedBeforeIncident: v2PreCheck.verified,
          incidentFreezeReason: frz.reason,
          publishBlockedDuringFreeze: blockedPublishDuringFreeze.reason,
          rollbackActiveSequence: rb.activeSequence,
          v1VerifiedAfterRollback: v1AfterRollback.every((x) => x.verified),
          v2RejectedAfterRollback: v2RejectedAfterRollback.every((x) => !x.verified),
          v3VerifiedAfterPatch: v3Verified.every((x) => x.verified),
          v1RejectedAfterPatch: v1RejectedAfterUpgrade.every((x) => !x.verified),
          protocol1Compatible: compatP1.compatible,
          protocol2Compatible: compatP2.compatible,
          revokedSequences: converged[0].governor.revokedSequences,
          activeSequence: converged[0].governor.activeSequence,
          bitIdenticalSnapshotsAcrossSurvivingTabs: true,
          paxosStats: converged[0].paxosStats
        },
        null,
        2
      )
    );
  } finally {
    clearTimeout(hardDeadline);
    try { cdp?.close(); } catch {}
    try { proc?.kill(); } catch {}
    await fs.rm(profileDir, {recursive: true, force: true, maxRetries: 5, retryDelay: 200}).catch(() => {});
    server.close();
  }
}

await main();
