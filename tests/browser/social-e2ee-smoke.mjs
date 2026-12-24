// Real 3-tab headless Chromium E2EE + IndexedDB reload + Multi-Paxos offline mailbox smoke test.
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import os from 'node:os';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEADLINE_MS = 120000;

const ALLOWLIST = new Set([
  '/lab/social-e2ee/',
  '/lab/social-e2ee/index.html',
  '/lab/social-e2ee/app.mjs',
  '/src/identity/identity.mjs',
  '/src/transport/session.mjs',
  '/src/consensus/ballot.mjs',
  '/src/consensus/wire.mjs',
  '/src/consensus/storage.mjs',
  '/src/consensus/paxos.mjs',
  '/src/consensus/peerlab-bridge.mjs',
  '/src/social/profile.mjs',
  '/src/social/e2ee.mjs',
  '/src/social/abuse.mjs',
  '/src/social/storage.mjs',
  '/src/social/paxos-mailbox.mjs'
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
    const resolved = reqPath === '/lab/social-e2ee/' ? '/lab/social-e2ee/index.html' : reqPath;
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

async function waitForReady(cdp, sessionId) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const ok = await evalTab(cdp, sessionId, 'Boolean(window.__socialLab && document.readyState === "complete")');
    if (ok) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('Timed out waiting for __socialLab');
}

async function createTab(cdp, url) {
  const {targetId} = await cdp.cmd('Target.createTarget', {url: 'about:blank'});
  const {sessionId} = await cdp.cmd('Target.attachToTarget', {targetId, flatten: true});
  await cdp.cmd('Runtime.enable', {}, sessionId);
  await cdp.cmd('Page.enable', {}, sessionId);
  await cdp.cmd('Page.navigate', {url}, sessionId);
  await waitForReady(cdp, sessionId);
  return {targetId, sessionId};
}

async function connectPair(cdp, tabA, peerIdA, tabB, peerIdB) {
  const offer = await evalTab(cdp, tabA.sessionId, `window.__socialLab.createOffer(${JSON.stringify(peerIdB)})`);
  const answer = await evalTab(
    cdp,
    tabB.sessionId,
    `window.__socialLab.acceptOffer(${JSON.stringify(peerIdA)}, ${JSON.stringify(offer)})`
  );
  await evalTab(cdp, tabA.sessionId, `window.__socialLab.acceptAnswer(${JSON.stringify(peerIdB)}, ${JSON.stringify(answer)})`);
  await Promise.all([
    evalTab(cdp, tabA.sessionId, `window.__socialLab.waitReadyAndAttach(${JSON.stringify(peerIdB)})`),
    evalTab(cdp, tabB.sessionId, `window.__socialLab.waitReadyAndAttach(${JSON.stringify(peerIdA)})`)
  ]);
}

async function waitMailboxMatch(cdp, tabs, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  let snaps;
  while (Date.now() < deadline) {
    snaps = await Promise.all(tabs.map((t) => evalTab(cdp, t.sessionId, 'window.__socialLab.snapshot()')));
    const m0 = JSON.stringify(snaps[0].mailbox);
    if (m0 === JSON.stringify(snaps[1].mailbox) && m0 === JSON.stringify(snaps[2].mailbox)) {
      return snaps;
    }
    await new Promise((r) => setTimeout(r, 30));
  }
  return snaps;
}

async function main() {
  const hardDeadline = setTimeout(() => {
    console.error(`social-e2ee-smoke exceeded hard deadline (${DEADLINE_MS}ms)`);
    process.exit(1);
  }, DEADLINE_MS);

  const server = await startStaticServer();
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}/lab/social-e2ee/`;
  const chromePath = await findChrome();
  const profileDir = await fs.mkdtemp(path.join(os.tmpdir(), 'synapse-p2-social-'));

  let proc;
  let cdp;
  try {
    ({proc, cdp} = await openConnectedCdp(chromePath, profileDir));
    const version = await cdp.cmd('Browser.getVersion');
    const roles = ['alice', 'bob', 'carol'];
    const tabs = await Promise.all(roles.map((r) => createTab(cdp, `${baseUrl}?role=${r}`)));

    // 1. Initialize persisted P-256 identity & ECDH keypairs
    const ids = await Promise.all(
      tabs.map((tab, i) => evalTab(cdp, tab.sessionId, `window.__socialLab.initKeys(${JSON.stringify(roles[i])})`))
    );
    assert.equal(ids.every((x) => !x.restored), true);
    const members = ids.map((x) => x.peerId);
    const clusterId = 'p2-social-e2ee-cluster';

    await Promise.all(
      tabs.map((tab, i) =>
        evalTab(
          cdp,
          tab.sessionId,
          `window.__socialLab.setupCluster(${JSON.stringify({clusterId, members, scope: roles[i]})})`
        )
      )
    );

    for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) {
      await connectPair(cdp, tabs[i], members[i], tabs[j], members[j]);
    }
    await evalTab(cdp, tabs[0].sessionId, 'window.__socialLab.electLeader()');

    // 2. Sign & publish all 3 profiles through Multi-Paxos + persist into IndexedDBSocialStore
    const signedProfiles = await Promise.all(
      tabs.map((tab, i) =>
        evalTab(
          cdp,
          tab.sessionId,
          `window.__socialLab.createMySignedProfile(${JSON.stringify({
            displayName: roles[i][0].toUpperCase() + roles[i].slice(1),
            bio: `Peer ${roles[i]} on Synapse P2`,
            seq: 1
          })})`
        )
      )
    );
    for (const prof of signedProfiles) {
      const pubRes = await evalTab(cdp, tabs[0].sessionId, `window.__socialLab.publishProfile(${JSON.stringify(prof)})`);
      assert.equal(pubRes.applied, true);
    }
    await waitMailboxMatch(cdp, tabs);
    await Promise.all(tabs.map((tab) => evalTab(cdp, tab.sessionId, 'window.__socialLab.syncVerifiedProfilesToLocalStore()')));

    // 3. Bob goes offline & reloads browser tab completely!
    await evalTab(cdp, tabs[1].sessionId, 'window.__socialLab.disconnectAllPeers()');
    await cdp.cmd('Page.reload', {}, tabs[1].sessionId);
    await waitForReady(cdp, tabs[1].sessionId);

    // 4. While Bob is offline, Alice encrypts secret message & posts across surviving 2/3 quorum (Alice + Carol)
    const secretText = 'Secret E2EE offline message delivered after reload!';
    const post = await evalTab(
      cdp,
      tabs[0].sessionId,
      `window.__socialLab.sendEncryptedOfflineMessage(${JSON.stringify({
        recipientPeerId: members[1],
        plaintext: secretText
      })})`
    );
    assert.equal(post.postRes.applied, true);
    assert.equal(post.envelopeJsonContainsPlaintext, false);

    // Carol cannot decrypt Bob's ciphertext and sees no plaintext in snapshot
    await new Promise((r) => setTimeout(r, 40));
    const carolSnap = await evalTab(cdp, tabs[2].sessionId, 'window.__socialLab.snapshot()');
    assert.equal(JSON.stringify(carolSnap.mailbox).includes(secretText), false);
    const unauth = await evalTab(
      cdp,
      tabs[2].sessionId,
      `window.__socialLab.tryUnauthorizedDecrypt(${JSON.stringify(members[1])})`
    );
    assert.equal(unauth.rejected, true);
    assert.match(unauth.message, /wrong-recipient/);

    // 5. Bob restores identity, ECDH private key, Paxos IndexedDB log, and Social IndexedDB store after reload!
    const bobReloadedId = await evalTab(cdp, tabs[1].sessionId, `window.__socialLab.initKeys('bob')`);
    assert.equal(bobReloadedId.restored, true);
    assert.equal(bobReloadedId.peerId, members[1]);
    await evalTab(
      cdp,
      tabs[1].sessionId,
      `window.__socialLab.setupCluster(${JSON.stringify({clusterId, members, scope: 'bob'})})`
    );

    // Reconnect Bob -> Alice and Bob -> Carol over fresh PeerLab WebRTC links & catch up via SYNC_REQUEST
    await connectPair(cdp, tabs[0], members[0], tabs[1], members[1]);
    await connectPair(cdp, tabs[2], members[2], tabs[1], members[1]);
    const syncedCount = await evalTab(cdp, tabs[1].sessionId, 'window.__socialLab.syncAndWaitInbox({expectedCount: 1})');
    assert.equal(syncedCount, 1);

    // Bob decrypts, persists to IndexedDBSocialStore, verifies duplicate rejection, and ACKs tombstone
    const recv = await evalTab(cdp, tabs[1].sessionId, 'window.__socialLab.receiveAndPersistInbox()');
    assert.equal(recv.decrypted.length, 1);
    assert.equal(recv.decrypted[0].plaintext, secretText);
    assert.equal(recv.duplicateRejected, true);

    const ackRes = await evalTab(
      cdp,
      tabs[0].sessionId,
      `window.__socialLab.ackDeliveredMessage(${JSON.stringify({recipientPeerId: members[1], msgId: post.msgId})})`
    );
    assert.equal(ackRes.applied, true);

    // 6. Verify IndexedDBSocialStore reload survival, deleteMessage, Blocklist drop, Abuse Report replication, & wipeAll
    const stoCheck = await evalTab(
      cdp,
      tabs[1].sessionId,
      `window.__socialLab.verifyReloadStorageAndBlocklist(${JSON.stringify({
        blockedSenderId: members[2],
        sampleMsgId: post.msgId
      })})`
    );
    assert.equal(stoCheck.reloadedOwnPeerId, members[1]);
    assert.equal(stoCheck.reloadedPeerCount, 3);
    assert.equal(stoCheck.reloadedMsgCount, 1);
    assert.equal(stoCheck.deleted, true);
    assert.equal(stoCheck.afterDelete, 0);
    assert.match(stoCheck.blockedError, /sender-blocked/);

    const wipeRes = await evalTab(cdp, tabs[1].sessionId, 'window.__socialLab.testWipeLocalStore()');
    assert.equal(wipeRes.ownProfile, null);
    assert.equal(wipeRes.messageCount, 0);
    assert.equal(wipeRes.peerProfileCount, 0);

    const reportObj = await evalTab(
      cdp,
      tabs[1].sessionId,
      `window.__socialLab.createAbuseReportForLeader(${JSON.stringify({
        accusedPeerId: members[2],
        reason: 'spam',
        evidenceDigest: 'c'.repeat(64)
      })})`
    );
    const reportRes = await evalTab(
      cdp,
      tabs[0].sessionId,
      `window.__socialLab.submitSignedAbuseReport(${JSON.stringify(reportObj)})`
    );
    assert.equal(reportRes.applied, true);

    const converged = await waitMailboxMatch(cdp, tabs);
    assert.equal(converged[0].mailbox.mailboxes[0].envelopes.length, 0);
    assert.equal(converged[0].mailbox.reports.length, 1);
    assert.deepEqual(converged[0].mailbox, converged[1].mailbox);
    assert.deepEqual(converged[0].mailbox, converged[2].mailbox);

    for (const tab of tabs) {
      await evalTab(cdp, tab.sessionId, 'window.__socialLab.close()');
    }

    console.log(
      JSON.stringify(
        {
          browser: version.product,
          userAgent: version.userAgent,
          clusterId,
          bobIdentityRestoredAfterReload: bobReloadedId.restored,
          bobPeerIdPreserved: bobReloadedId.peerId === members[1],
          envelopeContainedPlaintext: post.envelopeJsonContainsPlaintext,
          unauthorizedDecryptRejected: unauth.rejected,
          decryptedPlaintextMatched: recv.decrypted[0].plaintext === secretText,
          duplicateDecryptRejected: recv.duplicateRejected,
          idbPersistedAcrossReload: stoCheck.reloadedMsgCount === 1 && stoCheck.reloadedPeerCount === 3,
          userDeleteSucceeded: stoCheck.deleted && stoCheck.afterDelete === 0,
          userWipeSucceeded: wipeRes.ownProfile === null && wipeRes.messageCount === 0,
          blockedSenderDropped: stoCheck.blockedError,
          ackedMailboxEnvelopesRemaining: converged[0].mailbox.mailboxes[0].envelopes.length,
          replicatedAbuseReports: converged[0].mailbox.reports.length,
          bitIdenticalSnapshotsAcrossAll3Tabs: true,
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
