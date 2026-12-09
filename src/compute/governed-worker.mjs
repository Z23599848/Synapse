// Binds the consent governor and job guard to Multi-Paxos compute leases.
// Consent loss, preemption and deadline expiry are replicated as LEASE_REVOKE so no stale owner survives.

export async function sha256Hex(bytes) {
  const d = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
  return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const REASON_SAFE = /^[A-Za-z0-9._:-]{1,64}$/;

export class GovernedWorker {
  constructor({workerId, governor, guard, leases, kernels, now = () => Date.now()} = {}) {
    if (!workerId || !governor || !guard || !leases || !(kernels instanceof Map)) {
      throw new TypeError('workerId, governor, guard, leases and kernels required');
    }
    for (const name of guard.kernels.keys()) {
      if (!kernels.has(name)) throw new TypeError(`No executor for allowlisted kernel: ${name}`);
    }
    this.workerId = workerId;
    this.governor = governor;
    this.guard = guard;
    this.leases = leases;
    this.kernels = kernels;
    this._now = now;
    this._running = new Map();
    this._chain = Promise.resolve();
    this.governor.onTerminate = (info) => this._onTerminate(info);
  }

  // Serialise lease proposals from this worker so one leader never has concurrent slot contention.
  _submit(fn) {
    const run = this._chain.then(fn, fn);
    this._chain = run.catch(() => {});
    return run;
  }

  async _onTerminate({jobId, reason}) {
    const rec = this._running.get(jobId);
    if (!rec) return;
    const safe = REASON_SAFE.test(reason) ? reason : 'terminated';
    rec.revoked = await this._submit(() =>
      this.leases.revokeLease({
        jobId,
        shardId: rec.shardId,
        workerId: this.workerId,
        leaseEpoch: rec.leaseEpoch,
        reason: safe
      })
    );
  }

  async handleFrame(peerId, frame) {
    const blocked = this.governor.preflight();
    if (blocked) {
      this.governor.admit({});
      return {accepted: false, stage: 'consent', reason: blocked};
    }
    const inspected = this.guard.inspect(peerId, frame);
    if (!inspected.ok) return {accepted: false, stage: 'guard', reason: inspected.reason};
    const {job, release} = inspected;

    const adm = this.governor.admit({jobId: job.jobId, bytes: job.input.length, deadlineMs: job.deadlineMs});
    if (!adm.ok) {
      release();
      return {accepted: false, stage: 'governor', reason: adm.reason};
    }
    const {ticket} = adm;

    const existing = this.leases.getLease(job.jobId, job.shardId);
    const leaseEpoch = existing ? existing.epoch + 1 : 1;
    const rec = {shardId: job.shardId, leaseEpoch, revoked: null};
    this._running.set(job.jobId, rec);

    try {
      const acquired = await this._submit(() =>
        this.leases.acquireLease({
          jobId: job.jobId,
          shardId: job.shardId,
          workerId: this.workerId,
          leaseEpoch,
          modelHash: job.modelHash,
          ttlMs: Math.min(300000, ticket.deadlineMs + 1000),
          issuedAt: this._now()
        })
      );
      if (!acquired.applied) {
        ticket.done();
        return {accepted: false, stage: 'lease', reason: acquired.reason};
      }
      if (ticket.signal.aborted) {
        await this.governor.settled();
        return {accepted: true, completed: false, reason: String(ticket.signal.reason), slot: acquired.slot};
      }

      let output;
      try {
        output = await this.kernels.get(job.kernel)({input: job.input, signal: ticket.signal, job});
      } catch (err) {
        if (ticket.signal.aborted) {
          await this.governor.settled();
          return {accepted: true, completed: false, reason: String(ticket.signal.reason), slot: acquired.slot};
        }
        ticket.done();
        await this._submit(() =>
          this.leases.revokeLease({
            jobId: job.jobId,
            shardId: job.shardId,
            workerId: this.workerId,
            leaseEpoch,
            reason: 'executor-error'
          })
        );
        return {accepted: true, completed: false, reason: 'executor-error', slot: acquired.slot};
      }

      if (ticket.signal.aborted) {
        await this.governor.settled();
        return {accepted: true, completed: false, reason: String(ticket.signal.reason), slot: acquired.slot};
      }
      const resultHash = await sha256Hex(output);
      ticket.done();
      const completed = await this._submit(() =>
        this.leases.completeLease({
          jobId: job.jobId,
          shardId: job.shardId,
          workerId: this.workerId,
          leaseEpoch,
          resultHash
        })
      );
      return {
        accepted: true,
        completed: completed.applied,
        reason: completed.reason,
        resultHash,
        slot: completed.slot
      };
    } finally {
      release();
      this._running.delete(job.jobId);
    }
  }
}
