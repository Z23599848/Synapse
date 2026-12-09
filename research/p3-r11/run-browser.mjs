// Opt-in two-browser layer-sharded software WebGPU + WebRTC experiment; no npm dependencies.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {readFile, mkdtemp, rm, access} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';

if (process.env.SYNAPSE_GPU_LAB !== '1') {
  throw Error('Explicit opt-in required: SYNAPSE_GPU_LAB=1');
}

const root = resolve(import.meta.dirname, '../..');
const paths = [
  'research/p3-r11/host.html',
  'research/p3-r11/worker.html',
  'research/p3-r11/experiment.mjs',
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
  ].map((p) => 'research/p3-r03/vendor/pooled/engine/' + p)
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

const profile = await mkdtemp(join(tmpdir(), 'synapse-p3-r11-'));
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
    }, 45000);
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

async function openTab(url, readyExpr) {
  const {targetId} = await cmd('Target.createTarget', {url: 'about:blank'});
  const {sessionId} = await cmd('Target.attachToTarget', {targetId, flatten: true});
  await cmd('Page.enable', {}, sessionId);
  await cmd('Page.navigate', {url}, sessionId);
  await until(() => evaluate(sessionId, readyExpr), 15000, 'tab load ' + url);
  return sessionId;
}

async function runScenario(hostTab, workerTab, {sessionId, faultMode = 'none'}) {
  const offer = await evaluate(hostTab, 'window.p3R11Host.createOffer()');
  const answer = await evaluate(workerTab, `window.p3R11Worker.acceptOffer(${JSON.stringify(offer)})`);
  await evaluate(hostTab, `window.p3R11Host.acceptAnswer(${JSON.stringify(answer)})`);
  const [hostResult, workerResult] = await Promise.all([
    evaluate(hostTab, `window.p3R11Host.run({sessionId:${JSON.stringify(sessionId)},consent:true})`),
    evaluate(
      workerTab,
      `window.p3R11Worker.run({sessionId:${JSON.stringify(sessionId)},consent:true,faultMode:${JSON.stringify(faultMode)}})`
    )
  ]);
  return {hostResult, workerResult};
}

let chromeStderr = '';
const deadline = setTimeout(() => chrome?.kill('SIGKILL'), 90000);

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = 'http://127.0.0.1:' + server.address().port;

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

  const hostTab = await openTab(
    baseUrl + '/research/p3-r11/host.html',
    "document.readyState==='complete' && !!window.p3R11Host"
  );
  const workerTab = await openTab(
    baseUrl + '/research/p3-r11/worker.html',
    "document.readyState==='complete' && !!window.p3R11Worker"
  );

  // Scenario 1: Distributed two-browser happy path over real WebRTC + WebGPU
  const happy = await runScenario(hostTab, workerTab, {sessionId: 'p3-r11-happy-01', faultMode: 'none'});
  assert.equal(happy.hostResult.status, 'passed', happy.hostResult.error);
  assert.equal(happy.workerResult.status, 'passed', happy.workerResult.error);
  assert.equal(happy.hostResult.adapter.isFallbackAdapter, true);
  assert.equal(happy.workerResult.adapter.isFallbackAdapter, true);
  assert.equal(happy.hostResult.comparison.compared, 96);
  assert.equal(happy.hostResult.comparison.passed, true);
  assert.equal(happy.hostResult.statsAfterClose.activeCount, 0);
  assert.equal(happy.workerResult.statsAfterClose.activeCount, 0);

  // Scenario 2: Worker revokes consent / disconnects mid-generation (AI-004 fail closed)
  const revoke = await runScenario(hostTab, workerTab, {
    sessionId: 'p3-r11-revoke-02',
    faultMode: 'revoke-after-first'
  });
  assert.equal(revoke.workerResult.status, 'passed', revoke.workerResult.error);
  assert.equal(revoke.workerResult.faultInjected, 'revoke-after-first');
  assert.equal(revoke.hostResult.status, 'failed');
  assert.match(revoke.hostResult.error, /peer-control-revoke:worker-consent-revoked|channel-closed|channel-error/);
  assert.equal(revoke.hostResult.evidence.statsAfterClose.activeCount, 0);
  assert.equal(revoke.workerResult.statsAfterClose.activeCount, 0);

  // Scenario 3: Worker sends malformed/non-finite activation frame (SEC-002 fail closed)
  const corrupt = await runScenario(hostTab, workerTab, {
    sessionId: 'p3-r11-corrupt-03',
    faultMode: 'corrupt-hidden'
  });
  assert.equal(corrupt.workerResult.status, 'passed', corrupt.workerResult.error);
  assert.equal(corrupt.workerResult.faultInjected, 'corrupt-hidden');
  assert.equal(corrupt.hostResult.status, 'failed');
  assert.match(corrupt.hostResult.error, /non-finite activation element/);
  assert.equal(corrupt.hostResult.evidence.statsAfterClose.activeCount, 0);
  assert.equal(corrupt.workerResult.statsAfterClose.activeCount, 0);

  console.log(
    JSON.stringify({
      browser: info.Browser,
      scenarios: {
        happyPath: {
          status: happy.hostResult.status,
          hostAdapter: happy.hostResult.adapter,
          workerAdapter: happy.workerResult.adapter,
          comparison: happy.hostResult.comparison,
          tokenLatenciesMs: happy.hostResult.tokenLatenciesMs,
          hostStatsBeforeClose: happy.hostResult.statsBeforeClose,
          hostStatsAfterClose: happy.hostResult.statsAfterClose,
          workerStatsBeforeClose: happy.workerResult.statsBeforeClose,
          workerStatsAfterClose: happy.workerResult.statsAfterClose
        },
        workerRevokeFailClosed: {
          hostStatus: revoke.hostResult.status,
          hostError: revoke.hostResult.error,
          hostActiveCountAfterClose: revoke.hostResult.evidence.statsAfterClose.activeCount,
          workerActiveCountAfterClose: revoke.workerResult.statsAfterClose.activeCount
        },
        malformedActivationFailClosed: {
          hostStatus: corrupt.hostResult.status,
          hostError: corrupt.hostResult.error,
          hostActiveCountAfterClose: corrupt.hostResult.evidence.statsAfterClose.activeCount,
          workerActiveCountAfterClose: corrupt.workerResult.statsAfterClose.activeCount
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
