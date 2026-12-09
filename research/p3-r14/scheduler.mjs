/**
 * Capability-aware adaptive scheduler (AI-003 / CMP-002 / EVAL-001).
 * Evaluates eligible peers against host local execution baselines and only selects
 * layer sharding when memory constraints require it or measured sharded latency
 * outperforms local monolithic execution by `safetyMarginRatio`.
 */
export function selectPlacement({
  hostCapability,
  workers,
  quarantinedIds = new Set(),
  pausedIds = new Set(),
  jobSpec,
  safetyMarginRatio = 1.0
}) {
  if (!hostCapability || typeof hostCapability !== 'object') {
    throw new TypeError('hostCapability object required');
  }
  if (!Number.isFinite(hostCapability.localFullTokenMs) || hostCapability.localFullTokenMs <= 0) {
    throw new RangeError('hostCapability.localFullTokenMs must be positive');
  }
  if (!Number.isFinite(hostCapability.hostStageMs) || hostCapability.hostStageMs < 0) {
    throw new RangeError('hostCapability.hostStageMs must be non-negative');
  }
  if (!Number.isSafeInteger(hostCapability.maxGpuBytes) || hostCapability.maxGpuBytes < 65536) {
    throw new RangeError('hostCapability.maxGpuBytes must be >= 65536');
  }
  if (!Array.isArray(workers)) {
    throw new TypeError('workers must be an array');
  }
  if (!jobSpec || typeof jobSpec !== 'object') {
    throw new TypeError('jobSpec object required');
  }
  if (!Number.isSafeInteger(jobSpec.requiredFullGpuBytes) || jobSpec.requiredFullGpuBytes < 1) {
    throw new RangeError('jobSpec.requiredFullGpuBytes must be a positive integer');
  }
  if (!Number.isSafeInteger(jobSpec.requiredWorkerGpuBytes) || jobSpec.requiredWorkerGpuBytes < 1) {
    throw new RangeError('jobSpec.requiredWorkerGpuBytes must be a positive integer');
  }
  if (!Number.isSafeInteger(jobSpec.seqLen) || jobSpec.seqLen < 1) {
    throw new RangeError('jobSpec.seqLen must be a positive integer');
  }
  if (typeof safetyMarginRatio !== 'number' || !Number.isFinite(safetyMarginRatio) || safetyMarginRatio < 1.0) {
    throw new RangeError('safetyMarginRatio must be >= 1.0');
  }

  const qSet = quarantinedIds instanceof Set ? quarantinedIds : new Set(quarantinedIds);
  const pSet = pausedIds instanceof Set ? pausedIds : new Set(pausedIds);

  const eligible = [];
  const excluded = [];

  for (const w of workers) {
    if (!w || typeof w.workerId !== 'string') {
      continue;
    }
    if (qSet.has(w.workerId)) {
      excluded.push({workerId: w.workerId, reason: 'quarantined'});
      continue;
    }
    if (pSet.has(w.workerId)) {
      excluded.push({workerId: w.workerId, reason: 'paused'});
      continue;
    }
    if (w.consent !== true) {
      excluded.push({workerId: w.workerId, reason: 'no-consent'});
      continue;
    }
    if (w.foregroundState === 'foreground-busy') {
      excluded.push({workerId: w.workerId, reason: 'foreground-busy'});
      continue;
    }
    if (!Number.isFinite(w.maxGpuBytes) || w.maxGpuBytes < jobSpec.requiredWorkerGpuBytes) {
      excluded.push({workerId: w.workerId, reason: 'insufficient-gpu-bytes'});
      continue;
    }
    if (!Number.isSafeInteger(w.maxSeq) || w.maxSeq < jobSpec.seqLen) {
      excluded.push({workerId: w.workerId, reason: 'insufficient-max-seq'});
      continue;
    }

    const estimatedShardedTokenMs = Number(
      (hostCapability.hostStageMs + w.measuredTokenMs + 2 * w.rttMs).toFixed(3)
    );
    eligible.push({
      workerId: w.workerId,
      foregroundState: w.foregroundState,
      measuredTokenMs: w.measuredTokenMs,
      rttMs: w.rttMs,
      maxGpuBytes: w.maxGpuBytes,
      maxSeq: w.maxSeq,
      estimatedShardedTokenMs
    });
  }

  eligible.sort((a, b) => {
    if (a.estimatedShardedTokenMs !== b.estimatedShardedTokenMs) {
      return a.estimatedShardedTokenMs - b.estimatedShardedTokenMs;
    }
    return a.workerId.localeCompare(b.workerId);
  });

  const hostMemoryConstrained = hostCapability.maxGpuBytes < jobSpec.requiredFullGpuBytes;
  const estimatedLocalTokenMs = hostCapability.localFullTokenMs;

  if (eligible.length === 0) {
    return {
      mode: 'local-only',
      reason: hostMemoryConstrained ? 'host-constrained-no-eligible-workers' : 'no-eligible-workers',
      feasible: !hostMemoryConstrained,
      hostMemoryConstrained,
      primaryWorkerId: null,
      verifierWorkerId: null,
      estimatedLocalTokenMs,
      estimatedShardedTokenMs: null,
      rankedWorkers: [],
      excluded
    };
  }

  const best = eligible[0];
  const verifier = eligible[1] ?? null;

  if (hostMemoryConstrained) {
    return {
      mode: 'layer-sharded',
      reason: 'host-memory-constrained',
      feasible: true,
      hostMemoryConstrained: true,
      primaryWorkerId: best.workerId,
      verifierWorkerId: verifier?.workerId ?? null,
      estimatedLocalTokenMs,
      estimatedShardedTokenMs: best.estimatedShardedTokenMs,
      rankedWorkers: eligible,
      excluded
    };
  }

  if (best.estimatedShardedTokenMs * safetyMarginRatio < estimatedLocalTokenMs) {
    return {
      mode: 'layer-sharded',
      reason: 'measured-latency-gain',
      feasible: true,
      hostMemoryConstrained: false,
      primaryWorkerId: best.workerId,
      verifierWorkerId: verifier?.workerId ?? null,
      estimatedLocalTokenMs,
      estimatedShardedTokenMs: best.estimatedShardedTokenMs,
      rankedWorkers: eligible,
      excluded
    };
  }

  return {
    mode: 'local-only',
    reason: 'overhead-exceeds-gain',
    feasible: true,
    hostMemoryConstrained: false,
    primaryWorkerId: null,
    verifierWorkerId: null,
    bestCandidateWorkerId: best.workerId,
    estimatedLocalTokenMs,
    estimatedShardedTokenMs: best.estimatedShardedTokenMs,
    rankedWorkers: eligible,
    excluded
  };
}

/**
 * Summarize EVAL-001 comparative metrics between monolithic local baseline
 * and layer-sharded PeerLab + Multi-Paxos execution.
 */
export function summarizeBenchmark({localRun, shardedRun, placementDecision}) {
  if (!localRun || !shardedRun || !placementDecision) {
    throw new TypeError('localRun, shardedRun, and placementDecision required');
  }
  const tokenCount = localRun.tokenLatenciesMs?.length || localRun.tokens?.length || 1;
  const localWarmMs =
    typeof localRun.warmTokenMs === 'number' && Number.isFinite(localRun.warmTokenMs)
      ? localRun.warmTokenMs
      : localRun.totalMs / tokenCount;
  const shardedWarmMs =
    typeof shardedRun.warmTokenMs === 'number' && Number.isFinite(shardedRun.warmTokenMs)
      ? shardedRun.warmTokenMs
      : shardedRun.totalMs / tokenCount;

  const localPerTokenMs = Number((localRun.totalMs / tokenCount).toFixed(2));
  const shardedPerTokenMs = Number((shardedRun.totalMs / tokenCount).toFixed(2));
  const speedupRatio = Number((localPerTokenMs / shardedPerTokenMs).toFixed(4));
  const warmSpeedupRatio = Number((localWarmMs / shardedWarmMs).toFixed(4));

  return {
    tokenCount,
    localTotalMs: Number(localRun.totalMs.toFixed(2)),
    localPerTokenMs,
    localWarmTokenMs: Number(localWarmMs.toFixed(2)),
    shardedTotalMs: Number(shardedRun.totalMs.toFixed(2)),
    shardedPerTokenMs,
    shardedWarmTokenMs: Number(shardedWarmMs.toFixed(2)),
    speedupRatio,
    warmSpeedupRatio,
    shardedFaster: shardedPerTokenMs < localPerTokenMs,
    shardedWarmFaster: shardedWarmMs < localWarmMs,
    networkBytesTransferred: shardedRun.networkBytesTransferred ?? 0,
    logitsPassedBoth: Boolean(localRun.logitsComparison?.passed && shardedRun.logitsComparison?.passed),
    resultHashMatch: localRun.resultHash === shardedRun.resultHash,
    placementMode: placementDecision.mode,
    placementReason: placementDecision.reason
  };
}
