// Real 3-tab headless Chromium WebRTC Multi-Paxos quorum verification; no npm dependencies.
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
  '/lab/paxos/index.html',
  '/lab/paxos/app.mjs',
  '/src/consensus/ballot.mjs',
  '/src/consensus/wire.mjs',
  '/src/consensus/storage.mjs',
  '/src/consensus/paxos.mjs'
]);
const server = createServer(async (req, res) => {
  const path = req.url === '/lab/paxos/' ? '/lab/paxos/index.html' : req.url;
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

const profile = await mkdtemp(join(tmpdir(), 'synapse-paxos-'));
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

async function openPeerTab(url, nodeId, members, clusterId) {
  const {targetId} = await cmd('Target.createTarget', {url: 'about:blank'});
  const {sessionId} = await cmd('Target.attachToTarget', {targetId, flatten: true});
  await cmd('Page.enable', {}, sessionId);
  await cmd('Page.navigate', {url}, sessionId);
  await until(() => evaluate(sessionId, "document.readyState==='complete' && !!window.paxosLab"), 15000, nodeId + ' load');
  await evaluate(
    sessionId,
    `window.paxosLab.init(${JSON.stringify({clusterId, nodeId, members, roundTimeoutMs: 250, maxRetries: 3})})`
  );
  return sessionId;
}

async function connectPair(tabA, idA, tabB, idB) {
  const offer = await evaluate(tabA, `window.paxosLab.createOffer(${JSON.stringify(idB)})`);
  const answer = await evaluate(tabB, `window.paxosLab.acceptOffer(${JSON.stringify(idA)}, ${JSON.stringify(offer)})`);
  await Promise.all([
    evaluate(tabA, `window.paxosLab.acceptAnswer(${JSON.stringify(idB)}, ${JSON.stringify(answer)})`),
    evaluate(tabB, `window.paxosLab.waitOpen([${JSON.stringify(idA)}])`)
  ]);
}

let chromeStderr = '';
const deadline = setTimeout(() => chrome?.kill('SIGKILL'), 90000);

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/lab/paxos/index.html';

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

  const clusterId = 'synapse-webrtc-quorum';
  const members = ['peer-a', 'peer-b', 'peer-c'];
  const tabA = await openPeerTab(url, 'peer-a', members, clusterId);
  const tabB = await openPeerTab(url, 'peer-b', members, clusterId);
  const tabC = await openPeerTab(url, 'peer-c', members, clusterId);

  // Establish full 3-way real WebRTC mesh (A<->B, A<->C, B<->C)
  await connectPair(tabA, 'peer-a', tabB, 'peer-b');
  await connectPair(tabA, 'peer-a', tabC, 'peer-c');
  await connectPair(tabB, 'peer-b', tabC, 'peer-c');

  // Scenario 1: 3/3 Multi-Paxos steady-state 1-RTT commits
  const t0 = performance.now();
  await evaluate(tabA, 'window.paxosLab.electLeader()');
  const jobs = [
    {op: 'lease', job: 'j1'},
    {op: 'lease', job: 'j2'},
    {op: 'lease', job: 'j3'}
  ];
  for (const job of jobs) {
    const res = await evaluate(tabA, `window.paxosLab.propose(${JSON.stringify(job)})`);
    assert.equal(res.ok, true, res.error);
  }
  await until(async () => {
    const states = await Promise.all([tabA, tabB, tabC].map((t) => evaluate(t, 'window.paxosLab.state()')));
    return states.every((s) => s.committedLog.length === 3);
  }, 10000, 'all 3 peers commit 3 slots');
  const scenario1Ms = Number((performance.now() - t0).toFixed(2));
  const states1 = await Promise.all([tabA, tabB, tabC].map((t) => evaluate(t, 'window.paxosLab.state()')));
  assert.equal(states1[0].stats.prepareSent, 1, 'steady-state Multi-Paxos should use 1 Phase-1 prepare');
  for (const st of states1) {
    assert.deepEqual(st.committedLog.map((e) => e.value), jobs);
  }

  // Scenario 2: Leader crash (peer-a disconnects) -> peer-b failover on 2/3 quorum
  const t1 = performance.now();
  await evaluate(tabA, 'window.paxosLab.disconnectAll()');
  await pause(150);
  await evaluate(tabB, 'window.paxosLab.electLeader()');
  const res4 = await evaluate(tabB, 'window.paxosLab.propose({op:"lease",job:"j4"})');
  assert.equal(res4.ok, true, res4.error);
  assert.equal(res4.slot, 3);
  await until(async () => {
    const [sb, sc] = await Promise.all([tabB, tabC].map((t) => evaluate(t, 'window.paxosLab.state()')));
    return sb.committedLog.length === 4 && sc.committedLog.length === 4;
  }, 10000, 'surviving 2/3 peers commit slot 3');
  const scenario2Ms = Number((performance.now() - t1).toFixed(2));
  const stateA2 = await evaluate(tabA, 'window.paxosLab.state()');
  assert.equal(stateA2.committedLog.length, 3, 'crashed leader remains isolated');

  // Scenario 3: Sub-quorum (1/3) MUST fail closed
  await evaluate(tabC, 'window.paxosLab.disconnectAll()');
  await pause(150);
  const subQuorum = await evaluate(tabB, 'window.paxosLab.propose({op:"lease",job:"j5"})');
  assert.equal(subQuorum.ok, false);
  assert.match(subQuorum.error, /no quorum/);
  const stateB3 = await evaluate(tabB, 'window.paxosLab.state()');
  assert.equal(stateB3.committedLog.length, 4, 'sub-quorum must not commit slot 4');

  console.log(
    JSON.stringify({
      browser: info.Browser,
      physicalHosts: 1,
      tabs: 3,
      scenarios: {
        steadyState3of3: {
          status: 'passed',
          elapsedMs: scenario1Ms,
          leaderPrepareSent: states1[0].stats.prepareSent,
          committedCount: 3
        },
        failover2of3: {
          status: 'passed',
          elapsedMs: scenario2Ms,
          newLeader: 'peer-b',
          committedCount: 4,
          isolatedNodeCount: stateA2.committedLog.length
        },
        subQuorum1of3FailClosed: {
          status: 'passed',
          error: subQuorum.error,
          committedCount: stateB3.committedLog.length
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
