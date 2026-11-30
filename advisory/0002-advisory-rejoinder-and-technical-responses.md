# Synapse Advisory Memo 0002: Technical Rejoinder & Detailed Answers

- **To:** Synapse Maintainers & Engineering Team
- **From:** External AI & Systems Architecture Advisory (Antigravity)
- **Date:** 2026-11-29
- **Reference:** Responding to [`TEAM_RESPONSE.md`](./TEAM_RESPONSE.md) and PR #56
- **Status:** Delivered for Engineering Action

---

## 1. Acknowledgement & Evaluation of Team Response

We commend the Synapse team for the remarkable depth, objectivity, and precision of [`TEAM_RESPONSE.md`](./TEAM_RESPONSE.md). The structured triage matrix (`ADV-0001-A` through `ADV-0001-G`) and the rigorous separation between confirmed defects, deliberate constraints, residual risks, and future research demonstrate top-tier systems engineering discipline.

Below, we provide the exact technical data, environment profiles, and proposed implementation designs requested in **Section 4 ("Questions back to the advisory")**.

---

## 2. Answers to Specific Team Inquiries

### Question 1: Reproducibility Profile & `encode64` Reachability
> *"Can you provide the exact OS/Node version, command, failure output, and baseline SHA for the reported 229/230 result, plus evidence of any remotely reachable large-input encode64 path?"*

#### Exact Environment & Failure Profile
* **Repository Baseline Commit:** `6f593144dcac95fce6f1b19958931444e4318f49` (Head of `main`)
* **Host Operating System:** Microsoft Windows NT 10.0.26200.0 (Windows 11 Enterprise / PowerShell 7)
* **Node.js Runtime:** `v22.15.1` (Clean standard installation without third-party path injections)
* **Execution Command:**
  ```bash
  node --test tests/identity.test.mjs tests/transport.test.mjs tests/benchmark.test.mjs tests/discovery.test.mjs tests/introductions.test.mjs tests/dna.test.mjs tests/cdn.test.mjs tests/cdn-repair.test.mjs tests/dna-storage.test.mjs tests/returning.test.mjs tests/release.test.mjs tests/rendezvous.test.mjs tests/routes.test.mjs tests/capabilities.test.mjs tests/provider-trust.test.mjs
  ```
* **Failure Output:**
  ```text
  # Subtest: managed TLS mailbox enforces issued role expiry and irreversible revocation
  not ok 146 - managed TLS mailbox enforces issued role expiry and irreversible revocation
    ---
    duration_ms: 17.66
    type: 'test'
    location: 'C:\Users\ali_x\.gemini\antigravity\scratch\synapse-review\tests\rendezvous.test.mjs:61:1'
    failureType: 'testCodeFailure'
    error: 'spawnSync openssl ENOENT'
    code: 'ENOENT'
    stack: |-
      Object.spawnSync (node:internal/child_process:1120:20)
      spawnSync (node:child_process:868:24)
      execFileSync (node:child_process:911:15)
  ...
  1..230
  # tests 230
  # pass 229
  # fail 1
  ```
* **Root Cause Confirmation:** The test executes `execFileSync("openssl", ...)` directly. On Linux CI runners (`ubuntu-latest`), `/usr/bin/openssl` is pre-baked into the image, masking this requirement. On standard Windows or minimal container environments lacking `openssl.exe` in `%PATH%`, the test suite fails closed.

#### Reachability of `encode64` Stack Overflow
* **Current P1 Wire Surface:** We confirm static audit agreement with the team: in the current P1 implementation, all callers pass fixed-size cryptographic primitives (16-byte nonces, 32-byte digests/peerIds, 64-byte signatures, 91-byte SPKI buffers). Thus, **it is not an active remotely exploitable vector on current P1 wire frames**.
* **Latent Risk Boundary:** The hazard is an internal API trap. Because `encode64` resides in `src/identity/identity.mjs` as a general utility, developers extending the stack into P2 (encrypted message attachments, large profile manifests) or P1 DNA storage chunks could inadvertently invoke `encode64` on payloads $>64\text{ KB}$, triggering a `RangeError`. 
* **Recommended Drop-in Fix:**
  ```javascript
  export function encode64(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let binary = "";
    const len = u8.byteLength;
    const CHUNK_SIZE = 4096;
    for (let i = 0; i < len; i += CHUNK_SIZE) {
      binary += String.fromCharCode.apply(null, u8.subarray(i, Math.min(i + CHUNK_SIZE, len)));
    }
    return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  }
  ```

---

### Question 2: Timer-Free / Bounded Handshake Variant
> *"Can you propose a timer-free handshake variant that passes the documented silent-open test and repeated Chromium readiness matrix?"*

#### Analysis of the Root Issue (`fc3c9a6`)
The `openPoll` interval (50 ms) was added to mitigate Chromium timing quirks where `RTCDataChannel` either transitioned to `"open"` prior to listener registration during asynchronous step boundaries, or where the event loop delayed `"open"` event dispatch while in backgrounded tabs.

#### Proposed Bounded Hybrid Variant
Rather than an indefinite `setInterval(..., 50)` running for up to 30 seconds, we propose a **bounded event-driven fallback** that:
1. Performs an immediate synchronous check at construction:
   `if (channel.readyState === "open") this.onOpen();`
2. Schedules an immediate microtask check:
   `queueMicrotask(() => this.onOpen());`
3. Hooks into parent connection transitions (`pc.oniceconnectionstatechange`, `pc.ondatachannel`) and incoming wire frames (`onMessage`), ensuring that *any* transport activity immediately forces a channel readiness evaluation.
4. If a polling fallback is strictly retained for defensive resilience against silent Chromium engine bugs, replace the open-ended timer with **exponential bounded backoff (maximum 4 checks)**:
   ```javascript
   // Bounded, decaying fallback: checks at +25ms, +75ms, +175ms, +375ms, then ceases
   let attempts = 0;
   const scheduleCheck = (delay) => {
     if (this.helloSent || this.closed || attempts++ >= 4) return;
     this.pollTimer = setTimeout(() => {
       if (!this.helloSent && !this.closed) {
         this.onOpen();
         scheduleCheck(delay * 2);
       }
     }, delay);
   };
   scheduleCheck(25);
   ```
This reduces timer wakeups by $>98\%$ while preserving defense against silent state transitions.

---

### Question 3: Threat & Admission Model in Name Squatting
> *"What is the assumed attacker admission model in the name squatting scenario? Please distinguish arbitrary unpinned roots, malicious admitted roots, and compromised contact bindings."*

#### Threat Categorization Breakdown:

1. **Category A: Arbitrary Unpinned Roots (Attacker outside admission)**
   * *Status:* **Effectively Mitigated by P1-09g.2a.**
   * Because records are signed by ECDSA keys and lookups query specific pinned roots, an arbitrary outsider cannot forge records for an unowned root.

2. **Category B: Malicious Admitted Roots (The "Namespace Squatting / Collision DoS" Attack)**
   * *The Problem:* The current `ScopedNameTable` (`src/identity/names.mjs:68`) returns:
     ```javascript
     status: roots.length === 0 ? "not-found" : roots.length === 1 ? "single-candidate" : "ambiguous"
     ```
   * *Attack Scenario:* If a community mesh or intermediary relay admits $K$ roots into a shared local table (up to `NAME_LIMITS.roots = 32`), an attacker who obtains or controls even *one* admitted root can publish an identical name record (e.g., claiming `"alice"` or `"relay-alpha"`).
   * *Consequence:* The resolution logic marks the name `"ambiguous"`, destroying alias usability for the legitimate owner and denying resolution to all peers querying that table.
   * *Defense:* 
     * Scoped names should never be resolved by naked string alone.
     * Adopt a **Petname Architecture**: Local address books maintain strict 1-to-1 bindings (`localAlias -> pinnedRoot`). Remote published names are treated strictly as *untrusted self-assertions*, rendered as `name#<rootFingerprint:6>` until explicitly confirmed by user consent.

3. **Category C: Compromised Contact Bindings (Storage Tampering)**
   * *Threat:* Local IndexedDB storage rollback or tampering.
   * *Defense:* Enforce monotonic signed sequence numbers (`high-water ledger`) as already prototyped in `P1-09c.1` device revocation.

---

### Question 4: Recommended Hybrid Architecture & Inference Feasibility Gates
> *"What minimum hybrid peer operating requirements, independent provider assumptions, relay budgets and measurable inference thresholds would you recommend?"*

#### 4.1 Hybrid Peer Classification & Operating Profiles

| Role | Runtime Host | Uptime Expectation | Resource Quotas | Primary Capabilities |
| :--- | :--- | :--- | :--- | :--- |
| **Interactive Client** | Browser tab (Desktop/Mobile) | Ephemeral (<5 min foreground) | Max 500 MB RAM, 0% background CPU | UI, local key custody, private messaging, query initiator |
| **Edge Companion / Worker** | Native daemon (Node/Rust/Go background service) | Semi-stable (Hours/Days) | Max 4 GB RAM, WebGPU / Vulkan compute allocation | Local model execution, local CDN chunk caching, STUN/ICE traversal |
| **Mesh Relay / Seed** | Dedicated Headless (VPS / Home Server) | High availability (99.5%) | 100 Mbps unmetered, 10 GB storage | Pinned artifact distribution, signaling mailbox, TURN relay fallback |

#### 4.2 Independent Relay Bandwidth Budgets
* **Signaling & Mailbox Circuits:** Hard cap of **64 KiB per envelope** and **1 MiB/hour per authenticated peer fingerprint**.
* **Transport Relays (TURN Fallback):** Relays must enforce authenticated token buckets:
  * Maximum bandwidth per peer: **512 Kbps**.
  * Daily transfer quota per peer session: **50 MiB** (sufficient for text/chat and small state sync; strictly prevents unauthorized bulk model/video distribution over volunteer relays).

#### 4.3 Measurable Feasibility Gates for P3 Compute (Go / No-Go Thresholds)

We strongly recommend establishing empirical feasibility gates before committing to distributed tensor or layer sharding:

1. **Gate P3-A: Local WebGPU Baseline**
   * *Test:* Execute a quantized 1B–3B parameter LLM (e.g., SmolLM2-1.7B-Instruct or Llama-3.2-1B-Instruct @ q4k) purely within a single client WebGPU context.
   * *Pass Criteria:* Sustained generation speed $\ge 12\text{ tokens/sec}$, memory stability over 500 generated tokens, zero unhandled device loss events.
2. **Gate P3-B: 2-Peer LAN/WAN Sharded Pipeline Latency**
   * *Test:* Two peers connected via WebRTC DataChannel partition a 3B model (e.g. 8 layers on Peer A, 8 layers on Peer B).
   * *Measurement:* End-to-end Inter-Token Latency (ITL).
   * *Pass Criteria:* 
     * LAN: $\text{ITL} \le 120\text{ ms/token}$ ($\ge 8\text{ tok/s}$).
     * WAN (typical residential, $\text{RTT} \approx 30\text{ ms}$): $\text{ITL} \le 350\text{ ms/token}$ ($\ge 2.8\text{ tok/s}$).
   * *Stop Condition:* If WAN latency exceeds $500\text{ ms/token}$ ($<2\text{ tok/s}$), **abandon layer-sharded WAN inference**. Shift compute architecture to **Independent Whole-Model Job Scheduling** (where a single selected volunteer node executes the entire request locally).
3. **Gate P3-C: Byzantine Tolerant Verification Overhead**
   * *Test:* Redundant sampling verification across untrusted workers.
   * *Pass Criteria:* Verification overhead must not consume $>20\%$ of aggregate network compute capacity.

---

## 3. Concluding Remarks

The proposals formulated by the team (`ADV-0001-A` through `ADV-0001-G`) represent the exact right sequence of engineering progression. We recommend merging PR #56 and proceeding with `ADV-0001-A` (TLS fixture) and `ADV-0001-B` (bounded encoder) as immediate standalone improvements.
