// P3-R12: Paxos-leased fault-tolerant layer-sharded WebGPU inference over authenticated PeerLab.
// Synthetic 2-layer model only; no model downloads, no remote arbitrary code jobs.
import {DenseEngine} from '../p3-r03/vendor/pooled/engine/dense.js';
import {parseSafetensors} from '../p3-r03/vendor/pooled/engine/safetensors.js';
import {preflightSafetensors} from '../p3-r05/preflight.mjs';
import {createControlledDevice} from '../p3-r07/controlled-device.mjs';
import {CFG} from '../p3-r08/initialize.mjs';
import {compareLogits, referenceLogits} from '../p3-r09/cpu-reference.mjs';
import {hostInventory, syntheticShardFile, workerInventory} from '../p3-r11/shard-protocol.mjs';
import {
  assertAuthorizedWorkerLease,
  encodeLeasedActivation,
  runWithAuthorizedWorkerLease,
  sha256LogitsHex
} from './leased-shard.mjs';

export const DEFAULT_TOKENS = Object.freeze([1, 4, 2]);

async function acquireFallbackAdapter(signal) {
  if (!globalThis.isSecureContext || !navigator.gpu) {
    throw new Error('WebGPU unavailable');
  }
  const adapter = await navigator.gpu.requestAdapter({forceFallbackAdapter: true});
  signal.throwIfAborted();
  if (!adapter) {
    throw new Error('fallback WebGPU adapter unavailable');
  }
  const info = adapter.info;
  if (info?.isFallbackAdapter !== true) {
    throw new Error('fallback adapter not confirmed');
  }
  const raw = await adapter.requestDevice();
  signal.throwIfAborted();
  return {
    raw,
    adapter: {
      vendor: info.vendor,
      architecture: info.architecture,
      device: info.device,
      description: info.description,
      isFallbackAdapter: info.isFallbackAdapter
    }
  };
}

export async function runLeasedWorkerShard({
  consent,
  signal,
  mux,
  coordinator,
  waitActivation,
  hostPeerId,
  localPeerId,
  jobId,
  shardId,
  leaseEpoch,
  expectedCount = DEFAULT_TOKENS.length,
  crashBeforeToken = null,
  onSimulatedCrash = null
} = {}) {
  if (consent !== true || !(signal instanceof AbortSignal)) {
    throw new Error('explicit local experiment consent required');
  }
  signal.throwIfAborted();

  // Fail closed BEFORE any WebGPU adapter/device acquisition if no active matching lease is committed.
  assertAuthorizedWorkerLease(coordinator, {jobId, shardId, workerId: localPeerId, leaseEpoch});

  const {raw, adapter} = await acquireFallbackAdapter(signal);
  let session;
  let scope = false;
  try {
    const inv = workerInventory();
    const file = syntheticShardFile(inv);
    preflightSafetensors(file, inv, {maxConvertedBytes: 16384});
    const tensors = parseSafetensors(file);

    raw.pushErrorScope('validation');
    scope = true;
    session = createControlledDevice(raw, {
      consent,
      signal,
      maxBytes: 65536,
      maxOperations: 4096,
      maxSubmissions: 16,
      maxWriteBytes: 1024
    });

    const engine = await DenseEngine.create({
      device: session.device,
      cfg: CFG,
      tensors,
      layerRange: [1, 2],
      hasEmbed: false,
      hasHead: false,
      maxSeq: 8,
      matvecVariant: 'naive',
      attnFast: false,
      fuse: false,
      mergeQKV: false,
      headRows: 0
    });

    let processed = 0;
    for (let pos = 0; pos < expectedCount; pos++) {
      signal.throwIfAborted();
      assertAuthorizedWorkerLease(coordinator, {jobId, shardId, workerId: localPeerId, leaseEpoch});

      const frame = await waitActivation({
        expectedJobId: jobId,
        expectedShardId: shardId,
        expectedEpoch: leaseEpoch,
        expectedFrom: hostPeerId,
        expectedStage: 'hidden-in',
        expectedPos: pos,
        timeoutMs: 12000,
        signal
      });

      if (crashBeforeToken === pos) {
        const statsBeforeClose = session.stats();
        session.close();
        if (scope) {
          try { await raw.popErrorScope(); } catch {}
          scope = false;
        }
        raw.destroy();
        if (typeof onSimulatedCrash === 'function') {
          await onSimulatedCrash();
        }
        return {
          status: 'crashed-simulated',
          role: 'worker',
          leaseEpoch,
          processed,
          adapter,
          statsBeforeClose,
          statsAfterClose: session.stats()
        };
      }

      const h1 = await runWithAuthorizedWorkerLease(
        coordinator,
        {jobId, shardId, workerId: localPeerId, leaseEpoch},
        () => engine.runHidden(frame.hidden, pos)
      );
      signal.throwIfAborted();

      const ok = mux.send(
        hostPeerId,
        encodeLeasedActivation({
          jobId,
          shardId,
          leaseEpoch,
          from: localPeerId,
          stage: 'hidden-out',
          pos,
          hidden: h1
        })
      );
      if (!ok) throw new Error('host-link-unavailable');
      processed++;
    }

    await session.device.queue.onSubmittedWorkDone();
    const validation = await raw.popErrorScope();
    scope = false;
    if (validation) throw new Error('GPU validation: ' + validation.message);
    if (engine.pos !== expectedCount) throw new Error('unexpected worker engine position');

    const statsBeforeClose = session.stats();
    session.close();
    return {
      status: 'passed',
      role: 'worker',
      leaseEpoch,
      processed,
      adapter,
      statsBeforeClose,
      statsAfterClose: session.stats()
    };
  } finally {
    session?.close();
    if (scope) {
      try { await raw.popErrorScope(); } catch {}
    }
    raw.destroy();
  }
}

export async function runLeasedHostWithFailover({
  consent,
  signal,
  mux,
  coordinator,
  waitActivation,
  localPeerId,
  jobId,
  shardId,
  primaryWorkerId,
  backupWorkerId,
  modelHash,
  tokens = DEFAULT_TOKENS
} = {}) {
  if (consent !== true || !(signal instanceof AbortSignal)) {
    throw new Error('explicit local experiment consent required');
  }
  signal.throwIfAborted();

  const {raw, adapter} = await acquireFallbackAdapter(signal);
  let session;
  let scope = false;
  try {
    const inv = hostInventory();
    const file = syntheticShardFile(inv);
    preflightSafetensors(file, inv, {maxConvertedBytes: 16384});
    const tensors = parseSafetensors(file);

    raw.pushErrorScope('validation');
    scope = true;
    session = createControlledDevice(raw, {
      consent,
      signal,
      maxBytes: 65536,
      maxOperations: 4096,
      maxSubmissions: 32,
      maxWriteBytes: 2048
    });

    const engine = await DenseEngine.create({
      device: session.device,
      cfg: CFG,
      tensors,
      layerRange: [0, 1],
      hasEmbed: true,
      hasHead: true,
      maxSeq: 8,
      matvecVariant: 'naive',
      attnFast: false,
      fuse: false,
      mergeQKV: false,
      headRows: 0
    });

    async function runWithWorker(workerId, leaseEpoch) {
      engine.reset();
      const logitsList = [];
      const tokenLatenciesMs = [];
      for (let pos = 0; pos < tokens.length; pos++) {
        signal.throwIfAborted();
        const t0 = performance.now();
        const leaseArgs = {jobId, shardId, workerId, leaseEpoch};
        const h0 = await runWithAuthorizedWorkerLease(
          coordinator,
          leaseArgs,
          () => engine.embedRun(tokens[pos], pos)
        );
        signal.throwIfAborted();

        const sent = mux.send(
          workerId,
          encodeLeasedActivation({
            jobId,
            shardId,
            leaseEpoch,
            from: localPeerId,
            stage: 'hidden-in',
            pos,
            hidden: h0
          })
        );
        if (!sent) {
          throw Object.assign(new Error('worker-disconnected'), {completedTokens: pos});
        }

        let reply;
        try {
          reply = await waitActivation({
            expectedJobId: jobId,
            expectedShardId: shardId,
            expectedEpoch: leaseEpoch,
            expectedFrom: workerId,
            expectedStage: 'hidden-out',
            expectedPos: pos,
            timeoutMs: pos === 0 ? 25000 : 10000,
            signal
          });
        } catch (err) {
          throw Object.assign(err, {completedTokens: pos});
        }

        const logits = await runWithAuthorizedWorkerLease(
          coordinator,
          leaseArgs,
          () => engine.headFromHidden(reply.hidden)
        );
        signal.throwIfAborted();
        tokenLatenciesMs.push(Number((performance.now() - t0).toFixed(3)));
        logitsList.push(Array.from(logits));
      }
      return {logitsList, tokenLatenciesMs};
    }

    // Attempt 1: acquire epoch 1 for primaryWorkerId
    const acq1 = await coordinator.acquireLease({
      jobId,
      shardId,
      workerId: primaryWorkerId,
      leaseEpoch: 1,
      modelHash,
      ttlMs: 10000,
      issuedAt: 1000
    }, {signal});
    if (!acq1.applied) throw new Error('primary lease acquire failed: ' + acq1.reason);

    let failedAttempt;
    try {
      await runWithWorker(primaryWorkerId, 1);
      throw new Error('expected primary worker crash for failover verification');
    } catch (err) {
      if (err.message === 'expected primary worker crash for failover verification') throw err;
      failedAttempt = {
        workerId: primaryWorkerId,
        leaseEpoch: 1,
        tokensCompletedBeforeFailure: err.completedTokens ?? 0,
        error: err.message
      };
    }

    // Failover over surviving 2/3 Paxos quorum: revoke epoch 1 and acquire epoch 2 for backupWorkerId
    const tFailoverStart = performance.now();
    const rev1 = await coordinator.revokeLease({
      jobId,
      shardId,
      workerId: primaryWorkerId,
      leaseEpoch: 1,
      reason: 'worker-crash-detected'
    }, {signal});
    if (!rev1.applied) throw new Error('lease revoke failed: ' + rev1.reason);

    const acq2 = await coordinator.acquireLease({
      jobId,
      shardId,
      workerId: backupWorkerId,
      leaseEpoch: 2,
      modelHash,
      ttlMs: 10000,
      issuedAt: 2000
    }, {signal});
    if (!acq2.applied) throw new Error('backup lease acquire failed: ' + acq2.reason);

    const recovered = await runWithWorker(backupWorkerId, 2);
    const recoveryElapsedMs = Number((performance.now() - tFailoverStart).toFixed(2));

    await session.device.queue.onSubmittedWorkDone();
    const validation = await raw.popErrorScope();
    scope = false;
    if (validation) throw new Error('GPU validation: ' + validation.message);

    const comparison = compareLogits(recovered.logitsList, referenceLogits([...tokens]));
    if (!comparison.passed) {
      throw Object.assign(new Error('recovered logits mismatch'), {evidence: comparison});
    }

    const resultHash = await sha256LogitsHex(recovered.logitsList);
    const comp = await coordinator.completeLease({
      jobId,
      shardId,
      workerId: backupWorkerId,
      leaseEpoch: 2,
      resultHash
    }, {signal});
    if (!comp.applied) throw new Error('lease complete failed: ' + comp.reason);

    const statsBeforeClose = session.stats();
    session.close();
    return {
      status: 'passed',
      role: 'host',
      adapter,
      tokens: [...tokens],
      failedAttempt,
      recoveryElapsedMs,
      recoveredLatenciesMs: recovered.tokenLatenciesMs,
      comparison,
      resultHash,
      completedLease: comp.lease,
      statsBeforeClose,
      statsAfterClose: session.stats()
    };
  } finally {
    session?.close();
    if (scope) {
      try { await raw.popErrorScope(); } catch {}
    }
    raw.destroy();
  }
}
