// P3-R11: bounded two-browser layer-sharded synthetic WebGPU experiment over WebRTC.
// No model downloads, no remote arbitrary code jobs, no production integration.
import {DenseEngine} from '../p3-r03/vendor/pooled/engine/dense.js';
import {parseSafetensors} from '../p3-r03/vendor/pooled/engine/safetensors.js';
import {preflightSafetensors} from '../p3-r05/preflight.mjs';
import {createControlledDevice} from '../p3-r07/controlled-device.mjs';
import {CFG} from '../p3-r08/initialize.mjs';
import {referenceLogits, compareLogits} from '../p3-r09/cpu-reference.mjs';
import {
  PROTOCOL_VERSION,
  hostInventory,
  workerInventory,
  syntheticShardFile,
  encodeActivationFrame,
  encodeControlFrame,
  decodeActivationFrame,
  createMonotonicSequenceGuard
} from './shard-protocol.mjs';

export const DEFAULT_TOKENS = Object.freeze([1, 4, 2]);
const MAX_QUEUED_FRAMES = 4;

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

function createChannelQueue(channel, signal) {
  if (!channel || typeof channel.send !== 'function' || channel.readyState !== 'open') {
    throw new Error('open RTCDataChannel required');
  }
  const messages = [];
  const waiters = [];
  let closedReason = null;

  function failAll(reason) {
    if (closedReason !== null) return;
    closedReason = reason;
    while (waiters.length > 0) {
      waiters.shift().reject(new Error(reason));
    }
  }

  function onMessage(ev) {
    if (typeof ev.data !== 'string') {
      failAll('non-text data channel frame');
      return;
    }
    if (waiters.length > 0) {
      waiters.shift().resolve(ev.data);
      return;
    }
    if (messages.length >= MAX_QUEUED_FRAMES) {
      failAll('channel receive queue overflow');
      return;
    }
    messages.push(ev.data);
  }

  const onClose = () => failAll('channel-closed');
  const onError = () => failAll('channel-error');
  const onAbort = () => failAll('aborted');

  channel.addEventListener('message', onMessage);
  channel.addEventListener('close', onClose);
  channel.addEventListener('error', onError);
  signal.addEventListener('abort', onAbort, {once: true});

  return {
    send(text) {
      if (signal.aborted) throw new Error('aborted');
      if (closedReason !== null || channel.readyState !== 'open') {
        throw new Error(closedReason ?? 'channel-closed');
      }
      channel.send(text);
    },
    receive() {
      if (signal.aborted) return Promise.reject(new Error('aborted'));
      if (messages.length > 0) return Promise.resolve(messages.shift());
      if (closedReason !== null || channel.readyState !== 'open') {
        return Promise.reject(new Error(closedReason ?? 'channel-closed'));
      }
      return new Promise((resolve, reject) => waiters.push({resolve, reject}));
    },
    cleanup() {
      channel.removeEventListener('message', onMessage);
      channel.removeEventListener('close', onClose);
      channel.removeEventListener('error', onError);
      signal.removeEventListener('abort', onAbort);
      failAll('session-ended');
    }
  };
}

export async function runHostPeer({consent, signal, channel, sessionId, tokens = DEFAULT_TOKENS} = {}) {
  if (consent !== true || !(signal instanceof AbortSignal)) {
    throw new Error('explicit local experiment consent required');
  }
  signal.throwIfAborted();
  const queue = createChannelQueue(channel, signal);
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
      maxSubmissions: 16,
      maxWriteBytes: 1024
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

    const seq = createMonotonicSequenceGuard({maxSeq: 8});
    const actual = [];
    const tokenLatenciesMs = [];

    for (let pos = 0; pos < tokens.length; pos++) {
      signal.throwIfAborted();
      if (session.stats().closed) throw new Error('host session closed');
      seq.advance(pos);

      const t0 = performance.now();
      const hidden0 = await engine.embedRun(tokens[pos], pos);
      signal.throwIfAborted();
      queue.send(encodeActivationFrame({sessionId, stage: 'hidden-in', pos, hidden: hidden0}));

      const rawReply = await queue.receive();
      const reply = decodeActivationFrame(rawReply, {
        expectedSessionId: sessionId,
        expectedStage: 'hidden-out',
        expectedPos: pos
      });

      const logits = await engine.headFromHidden(reply.hidden);
      signal.throwIfAborted();
      if (session.stats().closed) throw new Error('host session closed');
      tokenLatenciesMs.push(Number((performance.now() - t0).toFixed(3)));
      actual.push(Array.from(logits));
    }

    await session.device.queue.onSubmittedWorkDone();
    const validation = await raw.popErrorScope();
    scope = false;
    if (validation) throw new Error('GPU validation: ' + validation.message);
    signal.throwIfAborted();
    if (seq.current() !== tokens.length) throw new Error('unexpected sequence position');

    const comparison = compareLogits(actual, referenceLogits([...tokens]));
    const result = {
      mode: 'software-fallback-webgpu-layer-sharded',
      physicalGpuVerified: false,
      role: 'host',
      layerRange: [0, 1],
      adapter,
      tokens: [...tokens],
      actual,
      comparison,
      tokenLatenciesMs,
      statsBeforeClose: session.stats()
    };
    if (!comparison.passed) {
      throw Object.assign(new Error('logits mismatch'), {evidence: result});
    }
    session.close();
    return {...result, statsAfterClose: session.stats()};
  } catch (err) {
    try {
      if (channel?.readyState === 'open') {
        channel.send(encodeControlFrame({sessionId, type: 'abort', reason: 'host-failed'}));
      }
    } catch {}
    session?.close();
    throw Object.assign(err, {
      evidence: err.evidence ?? {role: 'host', statsAfterClose: session?.stats() ?? null}
    });
  } finally {
    queue.cleanup();
    session?.close();
    if (scope) {
      try {
        await raw.popErrorScope();
      } catch {}
    }
    raw.destroy();
  }
}

export async function runWorkerPeer({
  consent,
  signal,
  channel,
  sessionId,
  expectedCount = DEFAULT_TOKENS.length,
  faultMode = 'none'
} = {}) {
  if (consent !== true || !(signal instanceof AbortSignal)) {
    throw new Error('explicit local experiment consent required');
  }
  signal.throwIfAborted();
  const queue = createChannelQueue(channel, signal);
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
      maxSubmissions: 12,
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

    const seq = createMonotonicSequenceGuard({maxSeq: 8});
    let processed = 0;

    for (let pos = 0; pos < expectedCount; pos++) {
      signal.throwIfAborted();
      if (session.stats().closed) throw new Error('worker session closed');

      const rawIn = await queue.receive();
      const frame = decodeActivationFrame(rawIn, {
        expectedSessionId: sessionId,
        expectedStage: 'hidden-in',
        expectedPos: pos
      });
      seq.advance(frame.pos);

      if (faultMode === 'corrupt-hidden' && pos === 0) {
        queue.send(
          JSON.stringify({
            v: PROTOCOL_VERSION,
            kind: 'activation',
            sessionId,
            stage: 'hidden-out',
            pos,
            hidden: [0, 1, 2, 3, 4, 5, 6, null]
          })
        );
        const statsBeforeClose = session.stats();
        session.close();
        return {
          mode: 'software-fallback-webgpu-layer-sharded',
          physicalGpuVerified: false,
          role: 'worker',
          faultInjected: 'corrupt-hidden',
          layerRange: [1, 2],
          processed,
          adapter,
          statsBeforeClose,
          statsAfterClose: session.stats()
        };
      }

      const hidden1 = await engine.runHidden(frame.hidden, pos);
      signal.throwIfAborted();
      if (session.stats().closed) throw new Error('worker session closed');
      queue.send(encodeActivationFrame({sessionId, stage: 'hidden-out', pos, hidden: hidden1}));
      processed++;

      if (faultMode === 'revoke-after-first' && pos === 0) {
        queue.send(encodeControlFrame({sessionId, type: 'revoke', reason: 'worker-consent-revoked'}));
        try {
          channel.close();
        } catch {}
        const statsBeforeClose = session.stats();
        session.close();
        return {
          mode: 'software-fallback-webgpu-layer-sharded',
          physicalGpuVerified: false,
          role: 'worker',
          faultInjected: 'revoke-after-first',
          layerRange: [1, 2],
          processed,
          adapter,
          statsBeforeClose,
          statsAfterClose: session.stats()
        };
      }
    }

    await session.device.queue.onSubmittedWorkDone();
    const validation = await raw.popErrorScope();
    scope = false;
    if (validation) throw new Error('GPU validation: ' + validation.message);
    signal.throwIfAborted();
    if (engine.pos !== expectedCount) throw new Error('unexpected worker engine position');

    const statsBeforeClose = session.stats();
    session.close();
    return {
      mode: 'software-fallback-webgpu-layer-sharded',
      physicalGpuVerified: false,
      role: 'worker',
      layerRange: [1, 2],
      processed,
      adapter,
      statsBeforeClose,
      statsAfterClose: session.stats()
    };
  } catch (err) {
    session?.close();
    throw Object.assign(err, {
      evidence: err.evidence ?? {role: 'worker', statsAfterClose: session?.stats() ?? null}
    });
  } finally {
    queue.cleanup();
    session?.close();
    if (scope) {
      try {
        await raw.popErrorScope();
      } catch {}
    }
    raw.destroy();
  }
}
