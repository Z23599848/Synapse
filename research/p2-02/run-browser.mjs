// Opt-in real Chromium/WebRTC P2-02 research experiment; synthetic data only.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {access, mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {performance} from 'node:perf_hooks';
import {createMailbox} from '../../tests/support/rendezvous-mailbox.mjs';

if (process.env.SYNAPSE_P2_PROFILE_EXCHANGE_LAB !== '1') {
  throw new Error('Set SYNAPSE_P2_PROFILE_EXCHANGE_LAB=1 to run the isolated P2-02 browser experiment');
}

const root = resolve(import.meta.dirname, '../..');
const routes = new Set([
  '/research/p2-02/peer.html',
  '/research/p2-02/browser-page.mjs',
  '/research/p2-02/profile-exchange.mjs',
  '/research/p2-01b/profile-store.mjs',
  '/src/identity/identity.mjs',
  '/src/transport/session.mjs',
  '/src/discovery/rendezvous.mjs',
  '/src/discovery/contacts.mjs'
]);
const mime = {html: 'text/html; charset=utf-8', mjs: 'text/javascript; charset=utf-8'};
const server = createServer(async (request, response) => {
  const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
  if (request.method !== 'GET' || !routes.has(pathname)) {
    response.writeHead(404);
    response.end();
    return;
  }
  try {
    const data = await readFile(join(root, pathname));
    response.writeHead(200, {
      'Content-Type': mime[pathname.split('.').pop()],
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    response.end(data);
  } catch {
    response.writeHead(500);
    response.end();
  }
});

const pause = (ms) => new Promise((resolvePause) => setTimeout(resolvePause, ms));
async function until(fn, label, timeoutMs = 30000) {
  const end = performance.now() + timeoutMs;
  let last;
  while (performance.now() < end) {
    try {
      last = await fn();
      if (last) return last;
    } catch (error) {
      last = error?.message ?? String(error);
    }
    await pause(80);
  }
  throw new Error('Timeout: ' + label + ' (' + String(last) + ')');
}

const candidates = [
  process.env.CHROME_BIN,
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  process.env.ProgramFiles && join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'),
  process.env['ProgramFiles(x86)'] && join(process.env['ProgramFiles(x86)'], 'Google/Chrome/Application/chrome.exe'),
  process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe')
].filter(Boolean);
let executable;
for (const candidate of candidates) {
  try {
    await access(candidate);
    executable = candidate;
    break;
  } catch {}
}
assert.ok(executable, 'Chromium/Chrome executable required; set CHROME_BIN');

const profileDir = await mkdtemp(join(tmpdir(), 'synapse-p2-profile-exchange-'));
let chrome;
let websocket;
let serial = 0;
const pending = new Map();
const mailboxes = new Set();

function cdp(method, params = {}, sessionId) {
  return new Promise((resolveCommand, rejectCommand) => {
    const id = ++serial;
    const timer = setTimeout(() => {
      pending.delete(id);
      rejectCommand(new Error('CDP timeout: ' + method));
    }, 30000);
    pending.set(id, {resolve: resolveCommand, reject: rejectCommand, timer});
    websocket.send(JSON.stringify({id, method, params, ...(sessionId ? {sessionId} : {})}));
  });
}

async function evaluate(sessionId, expression) {
  const result = await cdp('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true
  }, sessionId);
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  }
  return result.result.value;
}

async function openTab(url) {
  const {targetId} = await cdp('Target.createTarget', {url: 'about:blank'});
  const {sessionId} = await cdp('Target.attachToTarget', {targetId, flatten: true});
  await cdp('Page.enable', {}, sessionId);
  await cdp('Runtime.enable', {}, sessionId);
  await cdp('Page.navigate', {url}, sessionId);
  await until(
    () => evaluate(sessionId, "document.readyState === 'complete' && !!window.__p2ProfileExchange"),
    'research page load'
  );
  return {targetId, sessionId};
}

const safe = (tab, expression) => evaluate(
  tab.sessionId,
  'window.__p2ProfileExchange.safe(() => ' + expression + ')'
);

function success(result) {
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.value;
}

function failure(result, expected) {
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.ok(result.error.includes(expected), 'Expected ' + expected + ', received ' + result.error);
  return result.error;
}

async function scope(tab) {
  return evaluate(tab.sessionId, 'window.__p2ProfileExchange.inspectScope()');
}

async function waitEvents(tab, count, label) {
  return until(
    () => evaluate(tab.sessionId, 'window.__p2ProfileExchange.events().length >= ' + count),
    label
  );
}

async function waitClosed(tab, label) {
  return until(
    () => evaluate(
      tab.sessionId,
      'window.__p2ProfileExchange.peerState()?.closed === true || window.__p2ProfileExchange.peerState()?.protocolClosed === true'
    ),
    label
  );
}

async function connectPair(A, B, idA, idB, origin) {
  await Promise.all([
    evaluate(A.sessionId, 'window.__p2ProfileExchange.pin(' + JSON.stringify(idB) + ')'),
    evaluate(B.sessionId, 'window.__p2ProfileExchange.pin(' + JSON.stringify(idA) + ')')
  ]);
  await Promise.all([
    evaluate(A.sessionId, 'window.__p2ProfileExchange.createPeer(' + JSON.stringify(idB) + ')'),
    evaluate(B.sessionId, 'window.__p2ProfileExchange.createPeer(' + JSON.stringify(idA) + ')')
  ]);
  const mailbox = await createMailbox({origins: [origin]});
  mailboxes.add(mailbox);
  try {
    const ready = await Promise.all([
      evaluate(
        A.sessionId,
        'window.__p2ProfileExchange.offerViaMailbox(' + JSON.stringify(mailbox.offer) + ')'
      ),
      evaluate(
        B.sessionId,
        'window.__p2ProfileExchange.answerViaMailbox(' + JSON.stringify(mailbox.answer) + ')'
      )
    ]);
    assert.deepEqual(ready, ['ready', 'ready']);
    await Promise.all([
      until(
        () => evaluate(A.sessionId, 'window.__p2ProfileExchange.peerState()?.protocolReady === true'),
        'initiator authenticated channel'
      ),
      until(
        () => evaluate(B.sessionId, 'window.__p2ProfileExchange.peerState()?.protocolReady === true'),
        'receiver authenticated channel'
      )
    ]);
    const bindings = await Promise.all([
      evaluate(A.sessionId, 'window.__p2ProfileExchange.attachExchange()'),
      evaluate(B.sessionId, 'window.__p2ProfileExchange.attachExchange()')
    ]);
    assert.deepEqual(bindings, [
      {local: idA, peerId: idB},
      {local: idB, peerId: idA}
    ]);
    const signaling = mailbox.stats();
    assert.ok(signaling.offerSent && signaling.offerTaken && signaling.answerSent && signaling.answerTaken);
    await mailbox.close();
    mailboxes.delete(mailbox);
    return signaling;
  } catch (error) {
    await mailbox.close().catch(() => {});
    mailboxes.delete(mailbox);
    throw error;
  }
}

async function endPair(A, B) {
  await Promise.all([
    evaluate(A.sessionId, 'window.__p2ProfileExchange.endConnection()'),
    evaluate(B.sessionId, 'window.__p2ProfileExchange.endConnection()')
  ]);
}

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const pageUrl = origin + '/research/p2-02/peer.html';
  chrome = spawn(executable, [
    '--headless=new',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--remote-debugging-port=0',
    '--user-data-dir=' + profileDir,
    'about:blank'
  ], {stdio: 'ignore'});
  chrome.on('error', () => {});
  const debugPort = await until(async () => {
    try {
      const value = (await readFile(join(profileDir, 'DevToolsActivePort'), 'utf8')).split('\n')[0];
      return /^\d+$/.test(value) ? value : false;
    } catch {
      return false;
    }
  }, 'Chromium DevTools port');
  const browserInfo = await (await fetch('http://127.0.0.1:' + debugPort + '/json/version')).json();
  websocket = new WebSocket(browserInfo.webSocketDebuggerUrl);
  await once(websocket, 'open');
  websocket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    const item = pending.get(message.id);
    if (!item) return;
    pending.delete(message.id);
    clearTimeout(item.timer);
    if (message.error) item.reject(new Error(message.error.message));
    else item.resolve(message.result);
  });

  const [A, B] = await Promise.all([openTab(pageUrl), openTab(pageUrl)]);
  const dbName = 'synapse-p2-02-' + Date.now();
  const [identityA, identityB] = await Promise.all([
    evaluate(A.sessionId, 'window.__p2ProfileExchange.initialize(' + JSON.stringify(dbName) + ')'),
    evaluate(B.sessionId, 'window.__p2ProfileExchange.initialize(' + JSON.stringify(dbName) + ')')
  ]);
  assert.notEqual(identityA.peerId, identityB.peerId);
  assert.equal(identityA.networkId, identityB.networkId);
  await Promise.all([
    evaluate(A.sessionId, 'window.__p2ProfileExchange.setConsent({store: true})'),
    evaluate(B.sessionId, 'window.__p2ProfileExchange.setConsent({store: true})')
  ]);
  await evaluate(A.sessionId, 'window.__p2ProfileExchange.openStore({provision: true})');
  await evaluate(B.sessionId, 'window.__p2ProfileExchange.openStore({provision: true})');

  const cases = [];
  await connectPair(A, B, identityA.peerId, identityB.peerId, origin);
  const initial = await scope(B);
  assert.equal(initial.revision, 0);
  const maximumProfile = await evaluate(
    A.sessionId,
    "window.__p2ProfileExchange.makeProfile({seq: 1, maxSize: true})"
  );

  await evaluate(A.sessionId, 'window.__p2ProfileExchange.setConsent({send: false})');
  failure(await safe(
    A,
    'window.__p2ProfileExchange.publish(' + JSON.stringify(maximumProfile) + ')'
  ), 'profile-publication-denied');
  assert.equal((await scope(B)).revision, initial.revision);
  await Promise.all([
    evaluate(A.sessionId, 'window.__p2ProfileExchange.setConsent({send: true})'),
    evaluate(B.sessionId, 'window.__p2ProfileExchange.setConsent({receive: true, disclosure: true})')
  ]);
  cases.push('default-deny explicit sender policy');

  const firstSend = success(await safe(
    A,
    'window.__p2ProfileExchange.publish(' + JSON.stringify(maximumProfile) + ')'
  ));
  assert.equal(firstSend.queued, true);
  assert.equal(firstSend.profileBytes, maximumProfile.wireBytes);
  assert.ok(firstSend.discoveryBytes <= 3000);
  assert.ok(firstSend.transportBytes <= 4096);
  await waitEvents(B, 1, 'first signed profile commit');
  const acceptedEvents = await evaluate(B.sessionId, 'window.__p2ProfileExchange.events()');
  assert.equal(acceptedEvents[0].ok, true);
  assert.equal(acceptedEvents[0].applied, true);
  assert.equal(acceptedEvents[0].reason, 'active');
  const stored = await scope(B);
  assert.equal(stored.rows.length, 1);
  assert.equal(stored.rows[0].rootPeerId, identityA.peerId);
  assert.equal(stored.rows[0].sequence, 1);
  assert.equal(stored.rows[0].kind, 'active');
  const readable = await safe(
    B,
    'window.__p2ProfileExchange.read(' + JSON.stringify(identityA.peerId) + ')'
  );
  assert.equal(success(readable).alias, maximumProfile.body.alias);
  cases.push('authenticated signed profile verification and persistent commit');

  const secondSend = success(await safe(
    A,
    'window.__p2ProfileExchange.publish(' + JSON.stringify(maximumProfile) + ')'
  ));
  assert.notEqual(secondSend.requestId, firstSend.requestId);
  await waitEvents(B, 2, 'fresh request idempotent replay');
  const idempotentEvents = await evaluate(B.sessionId, 'window.__p2ProfileExchange.events()');
  assert.equal(idempotentEvents[1].ok, true);
  assert.equal(idempotentEvents[1].applied, false);
  assert.equal(idempotentEvents[1].reason, 'idempotent');
  cases.push('fresh request id gives idempotent observation');

  const foreignProfile = await evaluate(
    A.sessionId,
    "window.__p2ProfileExchange.makeProfile({alternateSigner: true, seq: 1, alias: 'foreign-profile'})"
  );
  const beforeForeign = await scope(B);
  failure(await safe(
    A,
    'window.__p2ProfileExchange.publish(' + JSON.stringify(foreignProfile) + ')'
  ), 'profile-root-pin-mismatch');
  assert.equal((await scope(B)).revision, beforeForeign.revision);
  assert.equal((await evaluate(B.sessionId, 'window.__p2ProfileExchange.events()')).length, 2);
  cases.push('foreign signing root rejected before send');

  await evaluate(A.sessionId, 'window.__p2ProfileExchange.rawSend(' + JSON.stringify(firstSend.frame) + ')');
  await waitEvents(B, 3, 'duplicate profile request id rejection');
  await waitClosed(B, 'replay closes the research link');
  const replayEvents = await evaluate(B.sessionId, 'window.__p2ProfileExchange.events()');
  assert.equal(replayEvents[2].ok, false);
  assert.equal(replayEvents[2].error, 'profile-request-replay');
  const afterRequestReplay = await scope(B);
  assert.equal(afterRequestReplay.revision, beforeForeign.revision);
  cases.push('duplicate profile request ID rejected without storage change');

  await endPair(A, B);
  await connectPair(A, B, identityA.peerId, identityB.peerId, origin);
  const beforeReceiveDenial = await scope(B);
  const deniedReceiveProfile = await evaluate(
    A.sessionId,
    "window.__p2ProfileExchange.makeProfile({seq: 2, alias: 'receive-denied'})"
  );
  await evaluate(B.sessionId, 'window.__p2ProfileExchange.setConsent({receive: false})');
  success(await safe(
    A,
    'window.__p2ProfileExchange.publish(' + JSON.stringify(deniedReceiveProfile) + ')'
  ));
  await waitClosed(B, 'receive consent denial at authenticated transport');
  const afterReceiveDenial = await scope(B);
  assert.equal(afterReceiveDenial.revision, beforeReceiveDenial.revision);
  assert.deepEqual(afterReceiveDenial.rows, beforeReceiveDenial.rows);
  cases.push('receive consent denial reaches no IndexedDB commit');
  await endPair(A, B);

  await evaluate(B.sessionId, 'window.__p2ProfileExchange.setConsent({receive: true})');
  await connectPair(A, B, identityA.peerId, identityB.peerId, origin);
  const beforeCommitRevocation = await scope(B);
  const commitRevocationProfile = await evaluate(
    A.sessionId,
    "window.__p2ProfileExchange.makeProfile({seq: 2, alias: 'commit-revocation'})"
  );
  await evaluate(B.sessionId, 'window.__p2ProfileExchange.setRevokeReceiveBeforePut(true)');
  success(await safe(
    A,
    'window.__p2ProfileExchange.publish(' + JSON.stringify(commitRevocationProfile) + ')'
  ));
  await waitEvents(B, 1, 'transaction-time receive revocation');
  await waitClosed(B, 'transaction authorization rejection closes link');
  const commitEvents = await evaluate(B.sessionId, 'window.__p2ProfileExchange.events()');
  assert.equal(commitEvents[0].ok, false);
  assert.equal(commitEvents[0].error, 'profile-observation-denied');
  const afterCommitRevocation = await scope(B);
  assert.equal(afterCommitRevocation.revision, beforeCommitRevocation.revision);
  assert.deepEqual(afterCommitRevocation.rows, beforeCommitRevocation.rows);
  cases.push('receive authorization rechecked inside the IndexedDB write transaction');
  await endPair(A, B);

  await evaluate(B.sessionId, 'window.__p2ProfileExchange.setConsent({receive: true})');
  await connectPair(A, B, identityA.peerId, identityB.peerId, origin);
  const secondProfile = await evaluate(
    A.sessionId,
    "window.__p2ProfileExchange.makeProfile({seq: 2, alias: 'persisted-after-reconnect'})"
  );
  const secondReceive = success(await safe(
    A,
    'window.__p2ProfileExchange.publish(' + JSON.stringify(secondProfile) + ')'
  ));
  assert.equal(secondReceive.queued, true);
  await waitEvents(B, 1, 'second-sequence profile acceptance');
  const connectedRead = await safe(
    B,
    'window.__p2ProfileExchange.read(' + JSON.stringify(identityA.peerId) + ')'
  );
  assert.equal(success(connectedRead).alias, 'persisted-after-reconnect');
  await endPair(A, B);
  await evaluate(B.sessionId, 'window.__p2ProfileExchange.closeStore()');
  await evaluate(B.sessionId, 'window.__p2ProfileExchange.openStore()');
  const reopenedRead = await safe(
    B,
    'window.__p2ProfileExchange.read(' + JSON.stringify(identityA.peerId) + ')'
  );
  assert.equal(success(reopenedRead).alias, 'persisted-after-reconnect');
  cases.push('strict IndexedDB close and reopen');

  const beforeStale = await scope(B);
  const staleReplay = success(await safe(
    A,
    'window.__p2ProfileExchange.makeProfile({seq: 1, alias: "stale-after-reopen"})'
  ));
  await connectPair(A, B, identityA.peerId, identityB.peerId, origin);
  success(await safe(
    A,
    'window.__p2ProfileExchange.publish(' + JSON.stringify(staleReplay) + ')'
  ));
  await waitEvents(B, 1, 'stale sequence rejection after reopen');
  await waitClosed(B, 'stale profile sequence closes link');
  const staleEvents = await evaluate(B.sessionId, 'window.__p2ProfileExchange.events()');
  assert.equal(staleEvents[0].ok, false);
  assert.equal(staleEvents[0].error, 'stale-profile-sequence');
  const afterStale = await scope(B);
  assert.equal(afterStale.revision, beforeStale.revision);
  assert.equal(afterStale.rows[0].sequence, 2);
  await endPair(A, B);
  cases.push('stale sequence rejection preserves latest stored profile');

  await evaluate(B.sessionId, 'window.__p2ProfileExchange.closeStore()');
  await evaluate(B.sessionId, 'window.__p2ProfileExchange.openStore()');
  const afterStaleReopen = await safe(
    B,
    'window.__p2ProfileExchange.read(' + JSON.stringify(identityA.peerId) + ')'
  );
  assert.equal(success(afterStaleReopen).alias, 'persisted-after-reconnect');

  await connectPair(A, B, identityA.peerId, identityB.peerId, origin);
  const withdrawal = await evaluate(
    A.sessionId,
    'window.__p2ProfileExchange.makeProfile({seq: 3, withdrawn: true})'
  );
  success(await safe(
    A,
    'window.__p2ProfileExchange.publish(' + JSON.stringify(withdrawal) + ')'
  ));
  await waitEvents(B, 1, 'signed withdrawal acceptance');
  const withdrawnScope = await scope(B);
  assert.equal(withdrawnScope.rows[0].sequence, 3);
  assert.equal(withdrawnScope.rows[0].kind, 'withdrawn');
  const hidden = await safe(
    B,
    'window.__p2ProfileExchange.read(' + JSON.stringify(identityA.peerId) + ')'
  );
  assert.equal(success(hidden), null);
  await endPair(A, B);
  await evaluate(B.sessionId, 'window.__p2ProfileExchange.closeStore()');
  await evaluate(B.sessionId, 'window.__p2ProfileExchange.openStore()');
  const reopenedWithdrawal = await safe(
    B,
    'window.__p2ProfileExchange.read(' + JSON.stringify(identityA.peerId) + ')'
  );
  assert.equal(success(reopenedWithdrawal), null);
  cases.push('signed withdrawal persists across IndexedDB reopen and is not displayed');

  const output = {
    case: 'P2-02 authenticated direct profile exchange research',
    browser: browserInfo.Browser,
    physicalHosts: 1,
    browserContexts: 2,
    identities: 2,
    signaling: 'signed P1 offer/answer through one-shot loopback mailbox',
    exchangeTransport: 'authenticated P1 WebRTC LabChannel',
    persistentStore: 'real IndexedDB, strict durability',
    cases,
    maxProfileBytes: firstSend.profileBytes,
    discoveryBytes: firstSend.discoveryBytes,
    transportBytes: firstSend.transportBytes,
    maxDiscoveryBytes: 3000,
    maxTransportFrameBytes: 4096,
    finalRootSequence: withdrawnScope.rows[0].sequence,
    finalRootKind: withdrawnScope.rows[0].kind,
    productRuntimeChanged: false,
    discoveryNodeIntegrated: false
  };
  console.log(JSON.stringify(output));
  await endPair(A, B);
  await evaluate(A.sessionId, 'window.__p2ProfileExchange.closeStore()');
  await evaluate(B.sessionId, 'window.__p2ProfileExchange.closeStore()');
} catch (error) {
  console.error(error?.stack ?? error);
  process.exitCode = 1;
} finally {
  for (const mailbox of mailboxes) await mailbox.close().catch(() => {});
  websocket?.close();
  for (const item of pending.values()) clearTimeout(item.timer);
  chrome?.kill();
  if (chrome && chrome.exitCode === null) {
    await Promise.race([once(chrome, 'exit').catch(() => {}), pause(2000)]);
  }
  if (server.listening) {
    server.closeAllConnections();
    await new Promise((resolveClose) => server.close(resolveClose));
  }
  await rm(profileDir, {recursive: true, force: true, maxRetries: 3, retryDelay: 200}).catch(() => {});
}
