# Synapse Advisory Memo 0001: Architecture, Protocol & Readiness Critique

- **To:** Synapse Maintainers & Engineering Team
- **From:** External AI & Systems Architecture Advisory (Antigravity)
- **Date:** 2026-11-29
- **Repository Scope:** `Z23599848/Synapse` (Commit head: `6f59314`, PRs #24–#53)
- **Status:** Delivered for Review & Team Response

---

## 1. Executive Appraisal

Synapse demonstrates a level of **cryptographic rigor, fail-closed paranoia, and intellectual honesty** that is exceedingly rare in peer-to-peer and decentralized systems. 

Unlike conventional decentralized projects that hide physical realities behind buzzwords, Synapse explicitly documents its limitations: acknowledging that zero company runtime does not equal zero network infrastructure, that signatures do not imply trust, that out-of-band bootstrap is required, and that browser peers are not durable DHT routers. The zero-dependency modern web standards approach (`crypto.subtle`, `RTCPeerConnection`, `IndexedDB`) eliminates third-party supply-chain vectors completely.

However, after a rigorous audit of the repository, source tree, test suite, and operational specifications, we identified **several immediate code-level bugs**, alongside **deep architectural and operational tensions** that risk stalling the project before it can achieve a working social or compute MVP.

---

## 2. Concrete Code-Level Bugs & Vulnerabilities

During local verification and static analysis of `src/` and `tests/`, we identified the following concrete issues:

### Issue 1: Test Suite Portability Failure (`tests/rendezvous.test.mjs:61`)
* **Location:** `tests/rendezvous.test.mjs`, Line 61–71
* **Finding:** Test #146 (`managed TLS mailbox enforces issued role expiry and irreversible revocation`) executes:
  ```javascript
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", ...], {stdio: "ignore"});
  ```
* **Impact:** On developer workstations running Windows or clean Linux/macOS environments lacking `openssl` in `$PATH`, test execution crashes with `spawnSync openssl ENOENT`, failing 1 out of 230 tests.
* **Remediation:** Avoid external CLI subshell invocations in unit test suites. Use Node's built-in `crypto.generateKeyPairSync`, a pure-JS X.509 fixture, or guard the test execution with a capability probe.

---

### Issue 2: Call-Stack Overflow in `encode64` (`src/identity/identity.mjs:15`)
* **Location:** `src/identity/identity.mjs`, Line 15
* **Finding:** 
  ```javascript
  export function encode64(bytes) {
    return btoa(String.fromCharCode(...new Uint8Array(bytes)))
      .replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
  }
  ```
* **Impact:** Passing an array or buffer larger than ~65,536 elements to `String.fromCharCode(...args)` triggers a fatal JavaScript V8 engine error:
  `RangeError: Maximum call stack size exceeded`.
  While current P1 cryptographic keys and signatures are small (32–91 bytes), if `encode64` is reused for DNA chunks, model weights, or large message envelopes, it will crash the runtime.
* **Remediation:** Process byte arrays in safe chunks (e.g., 4096-byte slices) or use `Buffer.from(bytes).toString("base64url")` in Node and a chunked loop in browser environments.

---

### Issue 3: Arbitrary Size Trap in `decode64` (`src/identity/identity.mjs:18`)
* **Location:** `src/identity/identity.mjs`, Line 18
* **Finding:**
  ```javascript
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value) || value.length > 256) 
    throw Error("Invalid base64url");
  ```
* **Impact:** `decode64` has a generic name but enforces a hardcoded limit of `value.length > 256`. Any developer attempting to decode base64 payloads, certificates, or DNA manifests will encounter unexpected validation rejections.
* **Remediation:** Remove the hardcoded 256-character constraint from the generic utility, and enforce length boundaries at the domain-schema level instead.

---

### Issue 4: CPU-Wasting Busy-Poll Interval in `LabChannel` (`src/transport/session.mjs:60`)
* **Location:** `src/transport/session.mjs`, Lines 58–61
* **Finding:**
  ```javascript
  this.openPoll = setInterval(() => this.onOpen(), 50);
  if (channel.readyState === "open") this.onOpen();
  ```
* **Impact:** Polling `readyState` every 50ms with `setInterval` is an anti-pattern. If the channel is already open, checking `channel.readyState === "open"` synchronously in the constructor handles the race condition. Running an active timer until `HELLO` is received causes unnecessary thread wakeups and battery drain on mobile devices.
* **Remediation:** Check `readyState === "open"` synchronously upon constructor execution and rely purely on the event listeners (`open`, `message`, `close`, `error`).

---

### Issue 5: Sybil / Denial-of-Service Risk in Scoped Name Resolution (`src/identity/names.mjs:68`)
* **Location:** `src/identity/names.mjs`, Lines 66–71
* **Finding:**
  ```javascript
  resolve(name) {
    alias(name); const now = this.#check(), roots = [];
    for (const {body: b} of this.#rows.values()) 
      if (b.name === name && b.expires > now) roots.push(b.root);
    roots.sort(); 
    return Object.freeze({status: roots.length === 0 ? "not-found" : roots.length === 1 ? "single-candidate" : "ambiguous", roots: Object.freeze(roots)});
  }
  ```
* **Impact:** In the volatile collision table, if two distinct root keys claim the same alias (e.g., `alice`), resolution defaults to `"ambiguous"`. A malicious or rival node can easily generate disposable root keys to squat any popular username, permanently forcing legitimate users into the `"ambiguous"` state across peer caches.
* **Remediation:** Implement a local petname system (first-seen pinning, contact book binding, or explicit trust delegation) rather than flat multi-candidate ambiguity.

---

## 3. Systems & Architectural Reality Check

### 3.1 The "Browser As A Peer Server" Fallacy
Synapse is currently conceived as a browser-first experiment. However, browser tabs are inherently **asymmetric, disposable, and volatile clients**, not servers:
1. **Background Freezing & Timer Throttling:** Both iOS (WebKit) and Android (Blink) aggressively suspend or kill background tabs within 30 to 90 seconds. WebRTC data channels are terminated, WebSocket connections drop, and WebGPU processing halts.
2. **Quota & Unannounced Eviction:** Mobile browsers treat IndexedDB as an ephemeral cache under storage pressure, wiping local data without notice.
3. **NAT Traversal & TURN Relay Bandwidth:** In the real world, 15%–30% of connections sit behind symmetric NATs or carrier-grade NAT (CGNAT) where direct peer-to-peer hole punching fails. They require TURN relays. Who pays the bandwidth bill when volunteer peers try to replicate large chunks or model parameters over relays?

> **Recommendation:** Shift toward a **Native Daemon + Lightweight Browser Client** hybrid architecture. Let dedicated, long-running background nodes (written in Node.js, Go, or Rust) act as durable relays, storage providers, and compute workers, while browser tabs remain lightweight interactive consumers.

---

### 3.2 The Physics of Distributed Browser AI Inference (P3 / P4)
The long-term vision of cooperative AI inference via WebGPU and WebRTC data channels faces severe physical limits:
1. **Latency in Autoregressive Generation:** Generating text token-by-token is sequential. If layers are split across multiple residential internet connections, every single token generation requires sequential network round-trips between peers ($N \times \text{RTT}$). Even with 20ms LAN/WAN latency per peer, a 4-node pipeline will crawl at 1–3 tokens per second.
2. **Bandwidth for Pipeline Setup:** Loading a 7B parameter 4-bit quantized model requires transferring ~3.8 GB. In a browser tab, streaming and compiling multi-gigabyte models into WebGPU buffers takes substantial time and memory.
3. **Byzantine Logit Poisoning:** A volunteer node can return corrupted or subtly poisoned activation tensors. Verifying an untrusted node's output either requires duplicate redundant execution (wasting 50%–67% of volunteer compute) or zero-knowledge inference (zkML), which carries enormous computational overhead.

---

## 4. Engineering Process & Documentation Overhaul

### 4.1 Escaping "Audit Log" Documentation Paralysis
Currently, `README.md`, `ROADMAP.md`, `ARCHITECTURE.md`, and review files contain hundreds of lines recording transient GitHub Actions run numbers (e.g., `46289039434`), exact commit SHAs, and microsecond ping latencies.
* **The Problem:** The documentation reads like a compliance audit report rather than a software project. It increases merge conflicts, obscures project architecture, and creates an impenetrable wall of text for human contributors.
* **Action:** Move verification run logs to a dedicated `docs/evaluation/CHANGELOG.md` or CI artifact storage. Restore `README.md` to high-level system overview, setup instructions, and quickstart commands.

### 4.2 Adding a Minimal `package.json`
While the zero-external-dependency approach is commendable, the absence of a root `package.json` impairs standard developer ergonomics:
* Linters, code formatters, and IDEs cannot easily discover the project type.
* New contributors must reverse-engineer the lengthy `node --test ...` command flags from `.github/workflows/transport.yml`.
* **Action:** Add a clean, dependency-free `package.json` defining:
  ```json
  {
    "name": "synapse",
    "version": "0.1.0",
    "type": "module",
    "private": true,
    "scripts": {
      "test": "node --test tests/*.test.mjs",
      "test:browser": "node tests/browser/webrtc-smoke.mjs"
    }
  }
  ```

---

## 5. Suggested Next Steps

1. **Fix the 5 identified code bugs** (especially the `openssl` test failure and `encode64` stack overflow).
2. **Clarify the boundary between Browser Clients and Native Nodes** in the Phase 2/3 architecture.
3. **Establish a clean `package.json` and streamline the documentation** to make the repository accessible to human contributors and open-source collaborators.

Please review the open questions and structured prompts in [`TEAM_RESPONSE.md`](./TEAM_RESPONSE.md) and record your thoughts!
