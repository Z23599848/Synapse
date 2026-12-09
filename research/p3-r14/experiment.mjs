import {DenseEngine} from '../p3-r03/vendor/pooled/engine/dense.js';
import {parseSafetensors} from '../p3-r03/vendor/pooled/engine/safetensors.js';
import {preflightSafetensors} from '../p3-r05/preflight.mjs';
import {createControlledDevice} from '../p3-r07/controlled-device.mjs';
import {CFG, expectedInventory, syntheticFile} from '../p3-r08/initialize.mjs';
import {compareLogits, referenceLogits} from '../p3-r09/cpu-reference.mjs';
import {hostInventory, syntheticShardFile, workerInventory} from '../p3-r11/shard-protocol.mjs';
import {encodeLeasedActivation, sha256LogitsHex} from '../p3-r12/leased-shard.mjs';
import {assertAuthorizedAdaptiveLease} from './capabilities.mjs';

export const TOKENS = Object.freeze([1, 4, 2]);
export const MAX_MODEL_SHARD_BYTES = 16384;

const utf8Encode = new TextEncoder();

export function sanitizeAdapterInfo(adapter) {
  const info = adapter?.info ?? {};
  return {
    vendor: String(info.vendor ?? ''),
    architecture: String(info.architecture ?? ''),
    device: String(info.device ?? ''),
    description: String(info.description ?? ''),
    isFallbackAdapter: Boolean(info.isFallbackAdapter ?? adapter?.isFallbackAdapter)
  };
}

async function acquireControlledDevice({
  consent,
  signal,
  maxBytes,
  maxOperations,
  maxSubmissions,
  maxWriteBytes
}) {
  if (typeof globalThis.navigator?.gpu?.requestAdapter !== 'function') {
    throw new Error('WebGPU navigator.gpu.requestAdapter unavailable');
  }
  let adapter = await globalThis.navigator.gpu.requestAdapter({powerPreference: 'high-performance'});
  if (!adapter) {
    adapter = await globalThis.navigator.gpu.requestAdapter({forceFallbackAdapter: true});
  }
  if (!adapter) {
    throw new Error('No WebGPU adapter available');
  }
  const adapterInfo = sanitizeAdapterInfo(adapter);
  const raw = await adapter.requestDevice();
  const ctrl = createControlledDevice(raw, {
    consent,
    signal,
    maxBytes,
    maxOperations,
    maxSubmissions,
    maxWriteBytes
  });
  return {adapterInfo, raw, ctrl};
}

function createNaiveEngine(tensors, ctrl, {layerRange, hasEmbed, hasHead}) {
  return DenseEngine.create({
    device: ctrl.device,
    cfg: CFG,
    tensors,
    layerRange,
    hasEmbed,
    hasHead,
    maxSeq: 8,
    matvecVariant: 'naive',
    attnFast: false,
    fuse: false,
    mergeQKV: false,
    headRows: 0
  });
}

function meanWarmLatency(latencies) {
  if (!Array.isArray(latencies) || latencies.length === 0) return 0;
  const slice = latencies.length > 1 ? latencies.slice(1) : latencies;
  const total = slice.reduce((a, b) => a + b, 0);
  return Number((total / slice.length).toFixed(3));
}

/**
 * Run the full 2-layer synthetic model locally on Host A as the monolithic baseline (AI-001/EVAL-001).
 */
export async function runLocalMonolithicBaseline({tokens = TOKENS, consent = true, signal} = {}) {
  if (consent !== true || !(signal instanceof AbortSignal)) {
    throw new Error('explicit consent and AbortSignal required');
  }
  const {adapterInfo, raw, ctrl} = await acquireControlledDevice({
    consent,
    signal,
    maxBytes: 262144,
    maxOperations: 4096,
    maxSubmissions: 16,
    maxWriteBytes: 2048
  });

  try {
    const file = syntheticFile();
    preflightSafetensors(file, expectedInventory(), {maxConvertedBytes: MAX_MODEL_SHARD_BYTES});
    const tensors = parseSafetensors(file);
    const engine = await createNaiveEngine(tensors, ctrl, {
      layerRange: [0, 2],
      hasEmbed: true,
      hasHead: true
    });
    engine.encodeAhead = false;
    engine.reset();

    const actual = [];
    const tokenLatenciesMs = [];
    const t0 = performance.now();
    for (const token of tokens) {
      const tTok0 = performance.now();
      const values = await engine.forwardToken(token);
      tokenLatenciesMs.push(Number((performance.now() - tTok0).toFixed(3)));
      actual.push(Array.from(values));
    }
    const totalMs = Number((performance.now() - t0).toFixed(3));
    const warmTokenMs = meanWarmLatency(tokenLatenciesMs);
    const resultHash = await sha256LogitsHex(actual);
    const logitsComparison = compareLogits(actual, referenceLogits([...tokens]));

    ctrl.close();
    return {
      tokens: [...tokens],
      totalMs,
      tokenLatenciesMs,
      warmTokenMs,
      logitsComparison,
      resultHash,
      adapterInfo,
      gpuStats: ctrl.stats()
    };
  } finally {
    ctrl.close();
    try {
      raw.destroy();
    } catch {
      // Ignore already-lost device cleanup errors.
    }
  }
}

/**
 * Measure a worker's real WebGPU layer-1 warm execution capability under bounded budgets.
 */
export async function probeWorkerCapability({
  localPeerId,
  consent = true,
  signal,
  foregroundState = 'idle',
  artificialLatencyMs = 0,
  rttMs = 1,
  maxGpuBytes = 524288,
  maxSeq = 8
}) {
  if (consent !== true || !(signal instanceof AbortSignal)) {
    throw new Error('explicit consent and AbortSignal required');
  }
  const {adapterInfo, raw, ctrl} = await acquireControlledDevice({
    consent,
    signal,
    maxBytes: maxGpuBytes,
    maxOperations: 4096,
    maxSubmissions: 8,
    maxWriteBytes: 1024
  });

  try {
    const inv = workerInventory();
    const file = syntheticShardFile(inv);
    preflightSafetensors(file, inv, {maxConvertedBytes: MAX_MODEL_SHARD_BYTES});
    const tensors = parseSafetensors(file);
    const engine = await createNaiveEngine(tensors, ctrl, {
      layerRange: [1, 2],
      hasEmbed: false,
      hasHead: false
    });
    engine.reset();

    const probeHidden = Float32Array.from([0.1, -0.2, 0.3, -0.1, 0.2, -0.3, 0.15, -0.05]);
    await engine.runHidden(probeHidden, 0); // compile & warm pipeline
    const tWarm0 = performance.now();
    await engine.runHidden(probeHidden, 1);
    const warmMs = performance.now() - tWarm0;
    const measuredTokenMs = Number(Math.max(0.1, warmMs + artificialLatencyMs).toFixed(3));

    ctrl.close();
    return {
      workerId: localPeerId,
      consent: true,
      foregroundState,
      maxGpuBytes,
      maxSeq,
      measuredTokenMs,
      rttMs: Number(Math.max(0, rttMs).toFixed(3)),
      adapterVendor: adapterInfo.vendor,
      adapterArchitecture: adapterInfo.architecture,
      isFallbackAdapter: adapterInfo.isFallbackAdapter,
      gpuStats: ctrl.stats()
    };
  } finally {
    ctrl.close();
    try {
      raw.destroy();
    } catch {
      // Ignore already-lost device cleanup errors.
    }
  }
}

/**
 * Run layer-1 worker shard execution only when authorized by an unpaused, unquarantined,
 * non-foreground-busy active Multi-Paxos lease.
 */
export async function runScheduledWorkerShard({
  coordinator,
  mux,
  waitActivation,
  localPeerId,
  hostPeerId,
  jobId,
  shardId = 'layer-1',
  leaseEpoch = 1,
  expectedCount = 3,
  consent = true,
  signal,
  maxOperations = 4096,
  maxSubmissions = 16,
  maxWriteBytes = 1024
}) {
  assertAuthorizedAdaptiveLease(coordinator, {
    jobId,
    shardId,
    workerId: localPeerId,
    leaseEpoch
  });

  const {adapterInfo, raw, ctrl} = await acquireControlledDevice({
    consent,
    signal,
    maxBytes: 524288,
    maxOperations,
    maxSubmissions,
    maxWriteBytes
  });

  const tStart = performance.now();
  let bytesSent = 0;
  try {
    const inv = workerInventory();
    const file = syntheticShardFile(inv);
    preflightSafetensors(file, inv, {maxConvertedBytes: MAX_MODEL_SHARD_BYTES});
    const tensors = parseSafetensors(file);
    const engine = await createNaiveEngine(tensors, ctrl, {
      layerRange: [1, 2],
      hasEmbed: false,
      hasHead: false
    });
    engine.reset();

    for (let pos = 0; pos < expectedCount; pos++) {
      assertAuthorizedAdaptiveLease(coordinator, {
        jobId,
        shardId,
        workerId: localPeerId,
        leaseEpoch
      });

      const act = await waitActivation({
        jobId,
        shardId,
        leaseEpoch,
        stage: 'hidden-in',
        pos,
        from: hostPeerId,
        timeoutMs: pos === 0 ? 30000 : 12000
      });

      const hOut = await engine.runHidden(act.hidden, pos);
      const wire = encodeLeasedActivation({
        jobId,
        shardId,
        leaseEpoch,
        from: localPeerId,
        stage: 'hidden-out',
        pos,
        hidden: Float32Array.from(hOut)
      });
      bytesSent += utf8Encode.encode(wire).byteLength;
      if (!mux.send(hostPeerId, wire)) {
        throw new Error(`Failed sending hidden-out for ${shardId} pos=${pos}`);
      }
    }

    ctrl.close();
    return {
      jobId,
      shardId,
      leaseEpoch,
      workerId: localPeerId,
      processed: expectedCount,
      bytesSent,
      elapsedMs: Number((performance.now() - tStart).toFixed(2)),
      adapterInfo,
      gpuStats: ctrl.stats()
    };
  } finally {
    ctrl.close();
    try {
      raw.destroy();
    } catch {
      // Ignore already-lost device cleanup errors.
    }
  }
}

/**
 * Host layer-0 + LM head execution paired with an adaptive-selected worker over PeerLab.
 * Records per-token latencies, host stage share, transferred activation bytes, and CPU-reference comparison.
 */
export async function runScheduledHostShard({
  coordinator,
  mux,
  waitActivation,
  hostPeerId,
  workerPeerId,
  jobId,
  shardId = 'layer-1',
  leaseEpoch = 1,
  tokens = TOKENS,
  consent = true,
  signal
}) {
  const {adapterInfo, raw, ctrl} = await acquireControlledDevice({
    consent,
    signal,
    maxBytes: 1048576,
    maxOperations: 8192,
    maxSubmissions: 24,
    maxWriteBytes: 2048
  });

  const tStart = performance.now();
  let networkBytesTransferred = 0;
  try {
    const inv = hostInventory();
    const file = syntheticShardFile(inv);
    preflightSafetensors(file, inv, {maxConvertedBytes: MAX_MODEL_SHARD_BYTES});
    const tensors = parseSafetensors(file);
    const engine = await createNaiveEngine(tensors, ctrl, {
      layerRange: [0, 1],
      hasEmbed: true,
      hasHead: true
    });
    engine.reset();

    const logits = [];
    const tokenLatenciesMs = [];
    const hostStageLatenciesMs = [];

    for (let pos = 0; pos < tokens.length; pos++) {
      const tTok0 = performance.now();
      const tHost0 = performance.now();
      const h0 = await engine.embedRun(tokens[pos], pos);
      const embedMs = performance.now() - tHost0;

      const wire = encodeLeasedActivation({
        jobId,
        shardId,
        leaseEpoch,
        from: hostPeerId,
        stage: 'hidden-in',
        pos,
        hidden: h0
      });
      const outWireBytes = utf8Encode.encode(wire).byteLength;
      networkBytesTransferred += outWireBytes;
      if (!mux.send(workerPeerId, wire)) {
        throw new Error(`Failed sending hidden-in to ${workerPeerId} pos=${pos}`);
      }

      const act = await waitActivation({
        jobId,
        shardId,
        leaseEpoch,
        stage: 'hidden-out',
        pos,
        from: workerPeerId,
        timeoutMs: pos === 0 ? 30000 : 12000
      });
      networkBytesTransferred += outWireBytes;

      const tHead0 = performance.now();
      const l = await engine.headFromHidden(act.hidden);
      const headMs = performance.now() - tHead0;

      logits.push(Array.from(l));
      hostStageLatenciesMs.push(Number((embedMs + headMs).toFixed(3)));
      tokenLatenciesMs.push(Number((performance.now() - tTok0).toFixed(3)));
    }

    const totalMs = Number((performance.now() - tStart).toFixed(3));
    const warmTokenMs = meanWarmLatency(tokenLatenciesMs);
    const hostStageMs = meanWarmLatency(hostStageLatenciesMs);
    const resultHash = await sha256LogitsHex(logits);
    const logitsComparison = compareLogits(logits, referenceLogits([...tokens]));

    const finalComplete = await coordinator.completeLease({
      jobId,
      shardId,
      workerId: workerPeerId,
      leaseEpoch,
      resultHash
    });

    ctrl.close();
    return {
      jobId,
      shardId,
      leaseEpoch,
      workerPeerId,
      tokens: [...tokens],
      totalMs,
      tokenLatenciesMs,
      warmTokenMs,
      hostStageLatenciesMs,
      hostStageMs,
      networkBytesTransferred,
      finalComplete,
      resultHash,
      logitsComparison,
      adapterInfo,
      gpuStats: ctrl.stats()
    };
  } finally {
    ctrl.close();
    try {
      raw.destroy();
    } catch {
      // Ignore already-lost device cleanup errors.
    }
  }
}
