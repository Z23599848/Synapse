// CMP-001: explicit informed opt-in, resource budgets, pause/revoke and foreground-aware compute.
// Pure ESM, zero dependencies, fail-closed: no job is admitted unless every consent and budget check passes.

export const DISCLOSURE_VERSION = 'synapse-compute-disclosure-v1';
export const DISCLOSURE_ITEMS = Object.freeze([
  'bandwidth-use',
  'cpu-gpu-memory-use',
  'foreground-policy',
  'no-hidden-work',
  'revocable-at-any-time'
]);
export const HARD_LIMITS = Object.freeze({
  maxConcurrentJobs: 4,
  maxJobMs: 120000,
  maxJobBytes: 1048576,
  maxDailyComputeMs: 3600000
});
export const DAY_MS = 86400000;
export const MAX_EVENTS = 256;

const BUDGET_KEYS = ['maxConcurrentJobs', 'maxJobMs', 'maxJobBytes', 'maxDailyComputeMs'];
const JOB_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const VISIBILITY = new Set(['visible', 'hidden']);

function assertInt(value, lo, hi, label) {
  if (!Number.isSafeInteger(value) || value < lo || value > hi) {
    throw new RangeError(`Invalid ${label}`);
  }
  return value;
}

function exactKeys(obj, keys) {
  return (
    obj !== null &&
    typeof obj === 'object' &&
    !Array.isArray(obj) &&
    Object.keys(obj).length === keys.length &&
    keys.every((k) => Object.hasOwn(obj, k))
  );
}

export function validateAcknowledgement(ack) {
  if (!exactKeys(ack, ['version', 'accepted']) || ack.version !== DISCLOSURE_VERSION) {
    throw new TypeError('Invalid disclosure acknowledgement');
  }
  if (!Array.isArray(ack.accepted)) {
    throw new TypeError('Invalid disclosure acknowledgement');
  }
  const got = [...ack.accepted].sort();
  if (got.length !== DISCLOSURE_ITEMS.length || got.some((v, i) => v !== DISCLOSURE_ITEMS[i])) {
    throw new TypeError('Every disclosure item must be explicitly accepted');
  }
}

export function validateBudgets(budgets) {
  if (!exactKeys(budgets, BUDGET_KEYS)) {
    throw new TypeError('Invalid budget fields');
  }
  return {
    maxConcurrentJobs: assertInt(budgets.maxConcurrentJobs, 1, HARD_LIMITS.maxConcurrentJobs, 'maxConcurrentJobs'),
    maxJobMs: assertInt(budgets.maxJobMs, 1, HARD_LIMITS.maxJobMs, 'maxJobMs'),
    maxJobBytes: assertInt(budgets.maxJobBytes, 1, HARD_LIMITS.maxJobBytes, 'maxJobBytes'),
    maxDailyComputeMs: assertInt(budgets.maxDailyComputeMs, 1, HARD_LIMITS.maxDailyComputeMs, 'maxDailyComputeMs')
  };
}

export class ConsentGovernor {
  constructor({
    now = () => Date.now(),
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = (t) => clearTimeout(t),
    onTerminate = null,
    visibility = 'visible'
  } = {}) {
    if (!VISIBILITY.has(visibility)) throw new TypeError('Invalid visibility');
    this._now = now;
    this._setTimer = setTimer;
    this._clearTimer = clearTimer;
    this.onTerminate = onTerminate;
    this.state = 'off';
    this.visibility = visibility;
    this.foregroundOnly = true;
    this.budgets = null;
    this._usage = {dayStart: 0, usedMs: 0};
    this._active = new Map();
    this._seq = 0;
    this._pending = new Set();
    this._events = [];
    this._rejected = new Map();
    this._totals = {admitted: 0, completed: 0, terminated: 0, terminateErrors: 0};
  }

  _event(type, extra = {}) {
    this._events.push({t: this._now(), type, ...extra});
    if (this._events.length > MAX_EVENTS) this._events.shift();
  }

  _reject(reason) {
    this._rejected.set(reason, (this._rejected.get(reason) ?? 0) + 1);
    this._event('reject', {reason});
    return {ok: false, reason};
  }

  get suspended() {
    return this.state === 'active' && this.foregroundOnly && this.visibility === 'hidden';
  }

  optIn({acknowledgement, budgets, foregroundOnly = true} = {}) {
    if (this.state === 'active' || this.state === 'paused') {
      throw new Error('Already opted in; revoke before re-consenting');
    }
    validateAcknowledgement(acknowledgement);
    const clean = validateBudgets(budgets);
    if (typeof foregroundOnly !== 'boolean') throw new TypeError('Invalid foregroundOnly');
    this.budgets = clean;
    this.foregroundOnly = foregroundOnly;
    this._usage = {dayStart: this._now(), usedMs: 0};
    this.state = 'active';
    this._event('opt-in', {foregroundOnly});
    return this.report();
  }

  pause() {
    if (this.state !== 'active') return this.report();
    this.state = 'paused';
    this._event('pause');
    this._terminateAll('paused');
    return this.report();
  }

  resume() {
    if (this.state !== 'paused') throw new Error('Not paused');
    this.state = 'active';
    this._event('resume');
    return this.report();
  }

  revoke() {
    if (this.state === 'revoked') return this.report();
    this.state = 'revoked';
    this.budgets = null;
    this._event('revoke');
    this._terminateAll('consent-revoked');
    return this.report();
  }

  setVisibility(visibility) {
    if (!VISIBILITY.has(visibility)) throw new TypeError('Invalid visibility');
    if (visibility === this.visibility) return this.report();
    this.visibility = visibility;
    this._event('visibility', {visibility});
    if (visibility === 'hidden' && this.foregroundOnly && this.state === 'active') {
      this._terminateAll('background-preempt');
    }
    return this.report();
  }

  // Cheap consent-only check callers can use before parsing untrusted input.
  preflight() {
    if (this.state === 'off') return 'consent-required';
    if (this.state === 'revoked') return 'consent-revoked';
    if (this.state === 'paused') return 'paused';
    if (this.suspended) return 'background-suspended';
    return null;
  }

  _refreshDay() {
    const t = this._now();
    if (t - this._usage.dayStart >= DAY_MS) {
      this._usage = {dayStart: t, usedMs: 0};
    }
  }

  admit({jobId, bytes, deadlineMs} = {}) {
    const blocked = this.preflight();
    if (blocked) return this._reject(blocked);
    if (typeof jobId !== 'string' || !JOB_ID_RE.test(jobId) || !Number.isSafeInteger(bytes) || bytes < 0 || !Number.isSafeInteger(deadlineMs) || deadlineMs < 1) {
      return this._reject('invalid-request');
    }
    if (this._active.size >= this.budgets.maxConcurrentJobs) return this._reject('concurrency-budget');
    if (bytes > this.budgets.maxJobBytes) return this._reject('job-bytes-budget');
    for (const t of this._active.values()) {
      if (t.jobId === jobId) return this._reject('duplicate-job');
    }
    this._refreshDay();
    const remaining = this.budgets.maxDailyComputeMs - this._usage.usedMs;
    if (remaining <= 0) return this._reject('daily-budget-exhausted');

    const effective = Math.min(deadlineMs, this.budgets.maxJobMs, remaining);
    const id = ++this._seq;
    const controller = new AbortController();
    const ticket = {
      id,
      jobId,
      controller,
      startedAt: this._now(),
      timer: null
    };
    ticket.timer = this._setTimer(() => this._terminate(id, 'deadline-exceeded'), effective);
    if (ticket.timer && typeof ticket.timer.unref === 'function') ticket.timer.unref();
    this._active.set(id, ticket);
    this._totals.admitted++;
    this._event('admit', {jobId, deadlineMs: effective});
    return {
      ok: true,
      ticket: {
        id,
        jobId,
        deadlineMs: effective,
        signal: controller.signal,
        done: () => this._finish(id)
      }
    };
  }

  _charge(ticket) {
    this._refreshDay();
    this._usage.usedMs += Math.max(0, this._now() - ticket.startedAt);
  }

  _finish(id) {
    const ticket = this._active.get(id);
    if (!ticket) return false;
    this._active.delete(id);
    this._clearTimer(ticket.timer);
    this._charge(ticket);
    this._totals.completed++;
    this._event('complete', {jobId: ticket.jobId});
    return true;
  }

  _terminate(id, reason) {
    const ticket = this._active.get(id);
    if (!ticket) return false;
    this._active.delete(id);
    this._clearTimer(ticket.timer);
    this._charge(ticket);
    this._totals.terminated++;
    this._event('terminate', {jobId: ticket.jobId, reason});
    ticket.controller.abort(reason);
    if (typeof this.onTerminate === 'function') {
      const p = Promise.resolve()
        .then(() => this.onTerminate({jobId: ticket.jobId, ticketId: id, reason}))
        .catch(() => {
          this._totals.terminateErrors++;
        })
        .finally(() => this._pending.delete(p));
      this._pending.add(p);
    }
    return true;
  }

  _terminateAll(reason) {
    for (const id of [...this._active.keys()]) this._terminate(id, reason);
  }

  async settled() {
    while (this._pending.size > 0) {
      await Promise.allSettled([...this._pending]);
    }
  }

  get activeCount() {
    return this._active.size;
  }

  report() {
    this._refreshDay();
    return {
      state: this.state,
      suspended: this.suspended,
      visibility: this.visibility,
      foregroundOnly: this.foregroundOnly,
      budgets: this.budgets ? {...this.budgets} : null,
      usedMs: this._usage.usedMs,
      activeJobs: [...this._active.values()].map((t) => t.jobId).sort(),
      totals: {...this._totals},
      rejected: Object.fromEntries([...this._rejected.entries()].sort((a, b) => a[0].localeCompare(b[0]))),
      eventCount: this._events.length
    };
  }

  events() {
    return this._events.map((e) => ({...e}));
  }
}
