// Opt-in research check against real Chromium IndexedDB; no product data is used.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {access, mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {performance} from 'node:perf_hooks';

if (process.env.SYNAPSE_P2_PROFILE_LAB !== '1') {
  throw new Error('Set SYNAPSE_P2_PROFILE_LAB=1 to run the isolated P2-01b research experiment');
}

const root = resolve(import.meta.dirname, '../..');
const routes = new Set([
  '/research/p2-01b/peer.html',
  '/research/p2-01b/browser-experiment.mjs',
  '/research/p2-01b/profile-store.mjs'
]);
const mime = {html: 'text/html; charset=utf-8', mjs: 'text/javascript; charset=utf-8'};
const server = createServer(async (request, response) => {
  const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
  if (!routes.has(pathname)) {
    response.writeHead(404);
    response.end();
    return;
  }
  try {
    const data = await readFile(join(root, pathname));
    response.writeHead(200, {
      'Content-Type': mime[pathname.split('.').pop()],
      'Cache-Control': 'no-store'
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

const profileDir = await mkdtemp(join(tmpdir(), 'synapse-p2-profile-lab-'));
let chrome;
let websocket;
let serial = 0;
const pending = new Map();
const cases = [];

function cdp(method, params = {}, sessionId) {
  return new Promise((resolveCommand, rejectCommand) => {
    const id = ++serial;
    const timer = setTimeout(() => {
      pending.delete(id);
      rejectCommand(new Error('CDP timeout: ' + method));
    }, 20000);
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
    () => evaluate(sessionId, "document.readyState === 'complete' && !!window.__p2ProfileStore"),
    'research fixture load'
  );
  return {targetId, sessionId};
}

const safe = (tab, expression) =>
  evaluate(tab.sessionId, 'window.__p2ProfileStore.safe(() => ' + expression + ')');

function expectFailure(result, expected) {
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.ok(result.error.includes(expected), 'Expected ' + expected + ', received ' + result.error);
  return result.error;
}

function expectSuccess(result) {
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.value;
}

async function lastResult(tab, label) {
  return until(
    () => evaluate(tab.sessionId, 'window.__p2ProfileStore.getLastResult()'),
    label
  );
}

async function waitAtBarrier(tab, label) {
  return until(
    () => evaluate(tab.sessionId, 'window.__p2ProfileStore.getBarrier()'),
    label
  );
}

async function startObserve(tab, profile) {
  return evaluate(
    tab.sessionId,
    'window.__p2ProfileStore.startObserve(' + JSON.stringify(profile) + ')'
  );
}

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const pageUrl = 'http://127.0.0.1:' + server.address().port + '/research/p2-01b/peer.html';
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

  const A = await openTab(pageUrl);
  const prefix = 'synapse-p2-01b-' + Date.now();
  const absentDb = prefix + '-absent';
  const emptyDb = prefix + '-empty';
  const mainDb = prefix + '-main';
  const quotaDb = prefix + '-quota';

  await evaluate(A.sessionId, 'window.__p2ProfileStore.setConfig({dbName: ' + JSON.stringify(absentDb) + '})');
  expectFailure(await safe(A, 'window.__p2ProfileStore.open()'), 'explicit-provision-required');
  await evaluate(A.sessionId, 'window.__p2ProfileStore.deleteDatabase(' + JSON.stringify(absentDb) + ')');

  await evaluate(A.sessionId, 'window.__p2ProfileStore.setConfig({dbName: ' + JSON.stringify(emptyDb) + '})');
  await evaluate(A.sessionId, 'window.__p2ProfileStore.createEmptyDatabase(' + JSON.stringify(emptyDb) + ')');
  await evaluate(A.sessionId, 'window.__p2ProfileStore.setConsent(false)');
  expectFailure(await safe(A, 'window.__p2ProfileStore.open()'), 'consent-required');
  await evaluate(A.sessionId, 'window.__p2ProfileStore.setConsent(true)');
  expectFailure(await safe(A, 'window.__p2ProfileStore.open()'), 'profile-scope-missing');
  const provisioned = expectSuccess(await safe(A, 'window.__p2ProfileStore.open({provision: true})'));
  assert.equal(provisioned, 'opened');
  const emptyScope = await evaluate(A.sessionId, 'window.__p2ProfileStore.inspectScope()');
  assert.equal(emptyScope.revision, 0);
  cases.push('explicit provision, missing scope, and consent denial');

  await evaluate(A.sessionId, 'window.__p2ProfileStore.close()');
  await evaluate(A.sessionId, 'window.__p2ProfileStore.setConfig({dbName: ' + JSON.stringify(mainDb) + '})');
  expectSuccess(await safe(A, 'window.__p2ProfileStore.open({provision: true})'));
  const initialScope = await evaluate(A.sessionId, 'window.__p2ProfileStore.inspectScope()');
  assert.equal(initialScope.revision, 0);
  const invalidSignature = await evaluate(
    A.sessionId,
    "window.__p2ProfileStore.makeProfile({alias: 'invalid-signature'})"
  );
  const invalidEnvelope = JSON.parse(invalidSignature.wire);
  invalidEnvelope.signature = 'A'.repeat(86);
  invalidSignature.wire = JSON.stringify(invalidEnvelope);
  expectFailure(await safe(
    A,
    'window.__p2ProfileStore.observe(' + JSON.stringify(invalidSignature) + ')'
  ), 'invalid-profile-signature');
  const first = await evaluate(A.sessionId, "window.__p2ProfileStore.makeProfile({alias: 'verified-first'})");
  expectSuccess(await safe(A, 'window.__p2ProfileStore.observe(' + JSON.stringify(first) + ')'));
  const readBody = expectSuccess(await safe(
    A,
    'window.__p2ProfileStore.read(' + JSON.stringify(first.rootPeerId) + ')'
  ));
  assert.equal(readBody.alias, 'verified-first');
  await evaluate(A.sessionId, 'window.__p2ProfileStore.close()');
  expectSuccess(await safe(A, 'window.__p2ProfileStore.open()'));
  const reopenedBody = expectSuccess(await safe(
    A,
    'window.__p2ProfileStore.read(' + JSON.stringify(first.rootPeerId) + ')'
  ));
  assert.equal(reopenedBody.alias, 'verified-first');
  cases.push('signed profile verification, read, and persisted reopen');

  const B = await openTab(pageUrl);
  await evaluate(B.sessionId, 'window.__p2ProfileStore.setConfig({dbName: ' + JSON.stringify(mainDb) + '})');
  const sharedClock = await evaluate(A.sessionId, 'window.__p2ProfileStore.getClock()');
  await evaluate(B.sessionId, 'window.__p2ProfileStore.setClock(' + sharedClock + ')');
  expectSuccess(await safe(B, 'window.__p2ProfileStore.open()'));
  const concurrentA = await evaluate(A.sessionId, "window.__p2ProfileStore.makeProfile({alias: 'concurrent-a'})");
  const concurrentB = await evaluate(A.sessionId, "window.__p2ProfileStore.makeProfile({alias: 'concurrent-b'})");
  await evaluate(A.sessionId, 'window.__p2ProfileStore.clearSnapshotEvents()');
  await evaluate(B.sessionId, 'window.__p2ProfileStore.clearSnapshotEvents()');
  await evaluate(A.sessionId, 'window.__p2ProfileStore.setHoldNextSnapshot(true)');
  await evaluate(B.sessionId, 'window.__p2ProfileStore.setHoldNextSnapshot(true)');
  await startObserve(A, concurrentA);
  await startObserve(B, concurrentB);
  await Promise.all([
    waitAtBarrier(A, 'tab A first concurrent snapshot'),
    waitAtBarrier(B, 'tab B first concurrent snapshot')
  ]);
  await Promise.all([
    evaluate(A.sessionId, 'window.__p2ProfileStore.releaseSnapshot()'),
    evaluate(B.sessionId, 'window.__p2ProfileStore.releaseSnapshot()')
  ]);
  const concurrentResults = await Promise.all([
    lastResult(A, 'tab A concurrent commit'),
    lastResult(B, 'tab B concurrent commit')
  ]);
  assert.ok(concurrentResults.every((result) => result.ok), JSON.stringify(concurrentResults));
  const attemptsA = await evaluate(A.sessionId, 'window.__p2ProfileStore.getSnapshotEvents()');
  const attemptsB = await evaluate(B.sessionId, 'window.__p2ProfileStore.getSnapshotEvents()');
  const attempts = [...attemptsA, ...attemptsB].map((event) => event.attempt);
  assert.ok(attempts.some((attempt) => attempt > 0), 'Concurrent update did not exercise a CAS retry');
  const concurrentScope = await evaluate(A.sessionId, 'window.__p2ProfileStore.inspectScope()');
  assert.ok(concurrentScope.rows.some((row) => row.rootPeerId === concurrentA.rootPeerId));
  assert.ok(concurrentScope.rows.some((row) => row.rootPeerId === concurrentB.rootPeerId));
  cases.push('two-tab optimistic conflict and bounded retry');

  const beforeConsentRace = await evaluate(A.sessionId, 'window.__p2ProfileStore.inspectScope()');
  const consentRaceProfile = await evaluate(A.sessionId, "window.__p2ProfileStore.makeProfile({alias: 'consent-race'})");
  await evaluate(A.sessionId, 'window.__p2ProfileStore.setRevokeConsentOnSnapshot(true)');
  await startObserve(A, consentRaceProfile);
  const consentRaceResult = await lastResult(A, 'consent revocation before commit');
  assert.equal(consentRaceResult.ok, false);
  assert.ok(consentRaceResult.error.includes('consent-required'), JSON.stringify(consentRaceResult));
  await evaluate(A.sessionId, 'window.__p2ProfileStore.setConsent(true)');
  const afterConsentRace = await evaluate(A.sessionId, 'window.__p2ProfileStore.inspectScope()');
  assert.equal(afterConsentRace.revision, beforeConsentRace.revision);
  assert.ok(!afterConsentRace.rows.some((row) => row.rootPeerId === consentRaceProfile.rootPeerId));
  cases.push('consent recheck prevents write after revocation');

  const beforeAbort = await evaluate(A.sessionId, 'window.__p2ProfileStore.inspectScope()');
  const abortProfile = await evaluate(A.sessionId, "window.__p2ProfileStore.makeProfile({alias: 'abort-rollback'})");
  await evaluate(A.sessionId, 'window.__p2ProfileStore.setAbortAfterPut(true)');
  await startObserve(A, abortProfile);
  const abortResult = await lastResult(A, 'transaction abort');
  assert.equal(abortResult.ok, false, JSON.stringify(abortResult));
  const afterAbort = await evaluate(A.sessionId, 'window.__p2ProfileStore.inspectScope()');
  assert.equal(afterAbort.revision, beforeAbort.revision);
  assert.ok(!afterAbort.rows.some((row) => row.rootPeerId === abortProfile.rootPeerId));
  cases.push('aborted write rolls back atomically');

  const removed = expectSuccess(await safe(
    A,
    'window.__p2ProfileStore.remove(' + JSON.stringify(concurrentA.rootPeerId) + ')'
  ));
  assert.equal(removed.applied, true);
  assert.equal(expectSuccess(await safe(
    A,
    'window.__p2ProfileStore.read(' + JSON.stringify(concurrentA.rootPeerId) + ')'
  )), null);
  expectFailure(await safe(A, 'window.__p2ProfileStore.observe(' + JSON.stringify(concurrentA) + ')'), 'removed-profile-replay');
  const readmitted = await evaluate(
    A.sessionId,
    "window.__p2ProfileStore.makeProfile({identityRoot: " + JSON.stringify(concurrentA.rootPeerId) +
      ", seq: 2, alias: 'readmitted-profile'})"
  );
  expectFailure(await safe(A, 'window.__p2ProfileStore.observe(' + JSON.stringify(readmitted) + ')'), 'profile-readmission-required');
  expectSuccess(await safe(
    A,
    'window.__p2ProfileStore.observe(' + JSON.stringify(readmitted) + ', {readmit: true})'
  ));
  const readmittedBody = expectSuccess(await safe(
    A,
    'window.__p2ProfileStore.read(' + JSON.stringify(concurrentA.rootPeerId) + ')'
  ));
  assert.equal(readmittedBody.alias, 'readmitted-profile');
  cases.push('removal marker, replay rejection, and explicit readmission');

  const beforeRollback = await evaluate(A.sessionId, 'window.__p2ProfileStore.inspectScope()');
  const savedClock = await evaluate(A.sessionId, 'window.__p2ProfileStore.getClock()');
  await evaluate(A.sessionId, 'window.__p2ProfileStore.setClock(1)');
  expectFailure(await safe(
    A,
    'window.__p2ProfileStore.read(' + JSON.stringify(concurrentB.rootPeerId) + ')'
  ), 'clock-rollback');
  await evaluate(A.sessionId, 'window.__p2ProfileStore.setClock(' + savedClock + ')');
  const afterRollback = await evaluate(A.sessionId, 'window.__p2ProfileStore.inspectScope()');
  assert.equal(afterRollback.revision, beforeRollback.revision);
  cases.push('clock rollback fails closed without a write');

  await evaluate(A.sessionId, 'window.__p2ProfileStore.close()');
  await evaluate(B.sessionId, 'window.__p2ProfileStore.close()');
  await evaluate(A.sessionId, 'window.__p2ProfileStore.setConfig({dbName: ' + JSON.stringify(quotaDb) + '})');
  expectSuccess(await safe(A, 'window.__p2ProfileStore.open({provision: true})'));
  const tooLarge = await evaluate(A.sessionId, "window.__p2ProfileStore.makeProfile({alias: 'oversized-wire'})");
  tooLarge.wire += ' '.repeat(1100);
  expectFailure(await safe(
    A,
    'window.__p2ProfileStore.observe(' + JSON.stringify(tooLarge) + ')'
  ), 'profile-wire-too-large');

  let largestWireBytes = 0;
  for (let index = 0; index < 32; index++) {
    const profile = await evaluate(
      A.sessionId,
      "window.__p2ProfileStore.makeProfile({maxSize: true, alias: 'quota-" + index + "'})"
    );
    largestWireBytes = Math.max(largestWireBytes, Buffer.byteLength(profile.wire, 'utf8'));
    expectSuccess(await safe(A, 'window.__p2ProfileStore.observe(' + JSON.stringify(profile) + ')'));
  }
  const rowQuota = await evaluate(A.sessionId, "window.__p2ProfileStore.makeProfile({alias: 'quota-overflow'})");
  expectFailure(await safe(A, 'window.__p2ProfileStore.observe(' + JSON.stringify(rowQuota) + ')'), 'profile-row-quota-exceeded');
  const quotaScope = await evaluate(A.sessionId, 'window.__p2ProfileStore.inspectScope()');
  assert.equal(quotaScope.rows.length, 32);
  const beforeTombstoneOverflow = quotaScope.revision;
  const firstQuotaRoot = quotaScope.rows[0].rootPeerId;
  expectSuccess(await safe(A, 'window.__p2ProfileStore.remove(' + JSON.stringify(firstQuotaRoot) + ')'));
  const afterTombstone = await evaluate(A.sessionId, 'window.__p2ProfileStore.inspectScope()');
  assert.equal(afterTombstone.rows.length, 32);
  assert.ok(afterTombstone.rows.some((row) => row.rootPeerId === firstQuotaRoot && row.kind === 'removed'));
  expectFailure(await safe(A, 'window.__p2ProfileStore.observe(' + JSON.stringify(rowQuota) + ')'), 'profile-row-quota-exceeded');
  const storedWireBytes = afterTombstone.rows.reduce(
    (sum, row) => sum + (row.wire ? Buffer.byteLength(row.wire, 'utf8') : 0),
    0
  );
  assert.ok(storedWireBytes <= 32768);
  assert.ok(largestWireBytes <= 1024);
  cases.push('per-wire bound, 32-row quota, and tombstones retain capacity');

  await evaluate(A.sessionId, 'window.__p2ProfileStore.close()');
  await evaluate(
    A.sessionId,
    'window.__p2ProfileStore.corruptRevision(' + JSON.stringify(quotaDb) + ', "invalid")'
  );
  expectFailure(await safe(A, 'window.__p2ProfileStore.open()'), 'corrupt-profile-store-state');
  await evaluate(A.sessionId, 'window.__p2ProfileStore.deleteDatabase(' + JSON.stringify(quotaDb) + ')');
  await evaluate(A.sessionId, 'window.__p2ProfileStore.deleteDatabase(' + JSON.stringify(emptyDb) + ')');
  cases.push('malformed persisted state fails closed');

  console.log(JSON.stringify({
    case: 'P2-01b IndexedDB profile-store research',
    browser: browserInfo.Browser,
    realIndexedDB: true,
    tabsUsed: 2,
    cases,
    concurrentAttempts: attempts,
    maxProfileWireBytes: largestWireBytes,
    storedWireBytesAt32Rows: storedWireBytes,
    rowsIncludingTombstones: afterTombstone.rows.length,
    revisionBeforeTombstone: beforeTombstoneOverflow,
    productRuntimeChanged: false
  }));
} catch (error) {
  console.error(error?.stack ?? error);
  process.exitCode = 1;
} finally {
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
