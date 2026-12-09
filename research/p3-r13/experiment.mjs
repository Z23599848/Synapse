import {DenseEngine} from '../p3-r03/vendor/pooled/engine/dense.js';
import {parseSafetensors} from '../p3-r03/vendor/pooled/engine/safetensors.js';
import {preflightSafetensors} from '../p3-r05/preflight.mjs';
import {createControlledDevice} from '../p3-r07/controlled-device.mjs';
import {CFG} from '../p3-r08/initialize.mjs';
import {compareLogits, referenceLogits} from '../p3-r09/cpu-reference.mjs';
import {hostInventory, syntheticShardFile, workerInventory} from '../p3-r11/shard-protocol.mjs';
import {encodeLeasedActivation, sha256LogitsHex} from '../p3-r12/leased-shard.mjs';
import {
  compareHiddenVectors,
  DEFAULT_ABS_TOL,
  DEFAULT_REL_TOL,
  hashHiddenVectorHex,
  sha256EvidenceHex
} from './spot-check.mjs';
import {assertAuthorizedQuarantinedLease} from './quarantine.mjs';

export const TOKENS = Object.freeze([1, 4, 2]);
export const SPOT_CHECK_POS = 1;
export const MAX_MODEL_SHARD_BYTES = 16384;
export const MAX_HOST_GPU_BYTES = 1048576;
export const MAX_WORKER_GPU_BYTES = 524288;

function sanitizeAdapterInfo(adapter) {
  const info = adapter?.info ?? {};
  return {
    vendor: String(info.vendor ?? ''),
    architecture: String(info.architecture ?? ''),
    device: String(info.device ?? ''),
    description: String(info.description ?? ''),
    isFallbackAdapter: Boolean(adapter?.isFallbackAdapter)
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

function buildEngineFromShard(inventory, ctrl, {layerRange, hasEmbed, hasHead}) {
  const file = syntheticShardFile(inventory);
  preflightSafetensors(file, inventory, {maxConvertedBytes: MAX_MODEL_SHARD_BYTES});
  const parsed = parseSafetensors(file);
  return DenseEngine.create({
    device: ctrl.device,
    cfg: CFG,
    tensors: parsed,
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

/**
 * Execute layer-1 worker shard over WebGPU only while authorized by an unquarantined active lease.
 * Optionally injects a bounded bias (`poisonDelta` on `h1[poisonIndex]`) at `poisonPos`
 * to simulate a Byzantine worker performing subtle activation poisoning.
 */
export async function runAuditableWorkerShard({
  coordinator,
  mux,
  waitActivation,
  localPeerId,
  hostPeerId,
  jobId,
  shardId,
  leaseEpoch,
  expectedCount,
  poisonPos = null,
  poisonIndex = 0,
  poisonDelta = 0.25,
  consent = true,
  signal,
  maxOperations = 4096,
  maxSubmissions = 16,
  maxWriteBytes = 1024
}) {
  assertAuthorizedQuarantinedLease(coordinator, {
    jobId,
    shardId,
    workerId: localPeerId,
    leaseEpoch
  });

  const {adapterInfo, raw, ctrl} = await acquireControlledDevice({
    consent,
    signal,
    maxBytes: MAX_WORKER_GPU_BYTES,
    maxOperations,
    maxSubmissions,
    maxWriteBytes
  });

  const tStart = performance.now();
  try {
    const engine = await buildEngineFromShard(workerInventory(), ctrl, {
      layerRange: [1, 2],
      hasEmbed: false,
      hasHead: false
    });
    engine.reset();

    for (let pos = 0; pos < expectedCount; pos++) {
      assertAuthorizedQuarantinedLease(coordinator, {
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

      const hOutRaw = await engine.runHidden(act.hidden, pos);
      const hidden = Float32Array.from(hOutRaw);
      if (poisonPos !== null && pos === poisonPos) {
        hidden[poisonIndex] += poisonDelta;
      }

      const wire = encodeLeasedActivation({
        jobId,
        shardId,
        leaseEpoch,
        from: localPeerId,
        stage: 'hidden-out',
        pos,
        hidden
      });
      const sent = mux.send(hostPeerId, wire);
      if (!sent) {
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
      poisonedAt: poisonPos,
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
 * Host layer-0 + LM head driver performing selective redundant spot-checking at `spotCheckPos`.
 * On divergence beyond `(absTol, relTol)`, commits WORKER_QUARANTINE over Multi-Paxos,
 * verifies fail-closed re-acquisition rejection for the quarantined worker, and fails over
 * cleanly to the honest verifier at `leaseEpoch = 2`.
 */
export async function runHostWithSpotCheck({
  coordinator,
  mux,
  waitActivation,
  hostPeerId,
  primaryPeerId,
  verifierPeerId,
  jobId,
  shardId = 'layer-1',
  auditShardId = 'layer-1:audit',
  tokens = TOKENS,
  spotCheckPos = SPOT_CHECK_POS,
  absTol = DEFAULT_ABS_TOL,
  relTol = DEFAULT_REL_TOL,
  modelHash,
  consent = true,
  signal,
  maxOperations = 8192,
  maxSubmissions = 48,
  maxWriteBytes = 4096
}) {
  const {adapterInfo, raw, ctrl} = await acquireControlledDevice({
    consent,
    signal,
    maxBytes: MAX_HOST_GPU_BYTES,
    maxOperations,
    maxSubmissions,
    maxWriteBytes
  });

  async function dispatchToWorker({targetPeerId, targetShardId, leaseEpoch, pos, hidden}) {
    const wire = encodeLeasedActivation({
      jobId,
      shardId: targetShardId,
      leaseEpoch,
      from: hostPeerId,
      stage: 'hidden-in',
      pos,
      hidden
    });
    if (!mux.send(targetPeerId, wire)) {
      throw new Error(`Failed sending hidden-in to ${targetPeerId} for ${targetShardId} pos=${pos}`);
    }
    return waitActivation({
      jobId,
      shardId: targetShardId,
      leaseEpoch,
      stage: 'hidden-out',
      pos,
      from: targetPeerId,
      timeoutMs: pos === 0 ? 30000 : 12000
    });
  }

  const tStart = performance.now();
  try {
    const engine = await buildEngineFromShard(hostInventory(), ctrl, {
      layerRange: [0, 1],
      hasEmbed: true,
      hasHead: true
    });
    engine.reset();

    let spotCheck = null;
    let quarantineResult = null;
    let reAcquireAttempt = null;
    let failoverLease = null;
    let epochUsed = 1;
    let h1ByPos = [];

    for (let pos = 0; pos < tokens.length; pos++) {
      const h0 = await engine.embedRun(tokens[pos], pos);
      if (pos <= spotCheckPos) {
        const [primaryAct, verifierAct] = await Promise.all([
          dispatchToWorker({
            targetPeerId: primaryPeerId,
            targetShardId: shardId,
            leaseEpoch: 1,
            pos,
            hidden: h0
          }),
          dispatchToWorker({
            targetPeerId: verifierPeerId,
            targetShardId: auditShardId,
            leaseEpoch: 1,
            pos,
            hidden: h0
          })
        ]);

        h1ByPos.push(primaryAct.hidden);

        if (pos === spotCheckPos) {
          const cmp = compareHiddenVectors(primaryAct.hidden, verifierAct.hidden, {absTol, relTol});
          const primaryHash = await hashHiddenVectorHex(primaryAct.hidden);
          const verifierHash = await hashHiddenVectorHex(verifierAct.hidden);
          spotCheck = {
            pos,
            ...cmp,
            primaryHash,
            verifierHash
          };

          await coordinator.completeLease({
            jobId,
            shardId: auditShardId,
            workerId: verifierPeerId,
            leaseEpoch: 1,
            resultHash: verifierHash
          });

          if (!cmp.ok) {
            const evidenceHash = await sha256EvidenceHex({
              jobId,
              shardId,
              pos,
              primaryPeerId,
              verifierPeerId,
              primaryHash,
              verifierHash,
              mismatchedIndices: cmp.mismatchedIndices,
              maxAbsDiff: cmp.maxAbsDiff
            });
            quarantineResult = await coordinator.quarantineWorker({
              workerId: primaryPeerId,
              verifierId: verifierPeerId,
              jobId,
              shardId,
              leaseEpoch: 1,
              pos,
              evidenceHash,
              reason: cmp.nonFinite ? 'non-finite-activation' : 'activation-divergence',
              maxAbsDiff: cmp.maxAbsDiff,
              issuedAt: Date.now()
            });
            reAcquireAttempt = await coordinator.acquireLease({
              jobId,
              shardId,
              workerId: primaryPeerId,
              leaseEpoch: 2,
              modelHash,
              ttlMs: 45000,
              issuedAt: Date.now() + 1
            });
            failoverLease = await coordinator.acquireLease({
              jobId,
              shardId,
              workerId: verifierPeerId,
              leaseEpoch: 2,
              modelHash,
              ttlMs: 45000,
              issuedAt: Date.now() + 2
            });
            epochUsed = 2;
            break;
          }
        }
      } else {
        const primaryAct = await dispatchToWorker({
          targetPeerId: primaryPeerId,
          targetShardId: shardId,
          leaseEpoch: 1,
          pos,
          hidden: h0
        });
        h1ByPos.push(primaryAct.hidden);
      }
    }

    if (epochUsed === 2) {
      h1ByPos = [];
      engine.reset();
      for (let pos = 0; pos < tokens.length; pos++) {
        const h0 = await engine.embedRun(tokens[pos], pos);
        const recovered = await dispatchToWorker({
          targetPeerId: verifierPeerId,
          targetShardId: shardId,
          leaseEpoch: 2,
          pos,
          hidden: h0
        });
        h1ByPos.push(recovered.hidden);
      }
    }

    const logits = [];
    for (let pos = 0; pos < tokens.length; pos++) {
      const l = await engine.headFromHidden(h1ByPos[pos]);
      logits.push(Array.from(l));
    }

    const resultHash = await sha256LogitsHex(logits);
    const activeWorkerId = epochUsed === 1 ? primaryPeerId : verifierPeerId;
    const finalComplete = await coordinator.completeLease({
      jobId,
      shardId,
      workerId: activeWorkerId,
      leaseEpoch: epochUsed,
      resultHash
    });

    const expected = referenceLogits(tokens);
    const logitsComparison = compareLogits(logits, expected);
    ctrl.close();

    return {
      jobId,
      shardId,
      epochUsed,
      activeWorkerId,
      spotCheck,
      quarantineResult,
      reAcquireAttempt,
      failoverLease,
      finalComplete,
      resultHash,
      logitsComparison,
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
