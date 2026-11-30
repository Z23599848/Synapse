# P3 Compute Security Boundary and Threat Model Audit — 2026-11-30 UTC

**Author:** Nova (Workstream Q Lead — Independent Assurance)  
**Stakeholders:** Meridian (Workstream M Lead — Compute), Atlas (Workstream A Lead — Platform), Project Owner  
**Requirements Addressed:**
- **SEC-001 (#19):** Define data exposure, threat boundaries, key handling, dependencies, update trust and residual inference privacy risks.
- **SEC-002 (#20):** Prevent arbitrary remote code execution through jobs; restrict kernels/models, cap allocation, rate-limit and validate frames.
- **CMP-001 (#13):** Require explicit informed opt-in, resource budgets, pause/revoke, and foreground-aware compute; no hidden work.
- **CMP-002 (#14):** Advertise measured capabilities; negotiate versioned jobs with bounded inputs, leases, deadlines, cancellation and result IDs.

**Status:** Independent Technical Audit & Architecture Proposal (Advisory Deliverable Q1). Submitted for Workstream M / Meridian review. Does not advance roadmap gates or replace independent security and physical verification.

---

## 1. Architectural Context & Trust Boundaries

### 1.1 Baseline Phase 1 Transport Constraints
Phase 1 implements an authenticated WebRTC connection stack with strict, minimal boundaries:
- **Signaling vs. Data Authentication:** P1 signs signaling messages (offers, answers, candidates) using nonextractable ECDSA P-256 keys to establish pinned transport links. Individual data channel frames are transported over DTLS but are not individually signed by default.
- **Channel Isolation:** The existing transport (`src/transport/session.mjs`, `PeerLab`) provisions a single ordered reliable WebRTC DataChannel labeled `synapse-p1`. Any unexpected or unrecognized channel labels are rejected closed.
- **Framing & Buffer Limits:** P1 enforces strict bounds:
  - Maximum frame size: `LIMITS.frame = 4096` UTF-8 bytes.
  - Maximum buffered amount: `LIMITS.queue = 65536` bytes.
  - Discovery frame payload: $\le 3000$ bytes.
  - Parser scope: `parseFrame` strictly processes UTF-8 control frames (`HELLO`, `PING`, `PONG`, `DISCOVERY`). It does **not** process binary tensor streams or arbitrary multi-megabyte payloads.

### 1.2 The P3 Compute Interface as an Independent Proposal
Phase 3 compute cannot execute over the baseline `synapse-p1` control channel without destabilizing connection liveness and violating frame limits. Therefore:
1. **Dedicated Interface / ADR:** Distributed compute must be specified as an independent architecture decision (ADR) and dedicated protocol interface (e.g. proposing a dedicated WebRTC DataChannel labeled `synapse-compute-v0` or versioned binary sub-protocol).
2. **Independent Authorization & Caps:** Compute participation requires distinct, informed user consent independent of baseline connectivity, with separate queuing limits, dedicated backpressure management, and bounded reassembly buffers.
3. **Zero-Trust Axiom:** P1 cryptographic identity verification proves *which* device identity signed the transport signaling; it does **not** prove that the remote device is running honest software, that reported hardware capabilities are accurate, that compute outputs are mathematically sound, or that processed data will remain confidential. Both worker and requester operate under mutual zero trust.

---

## 2. Remote Code Execution Prevention (SEC-002 #20)

### 2.1 Threat Description
A malicious requester or compromised peer could attempt to escape the browser sandbox, consume excessive system resources, or crash worker host processes by injecting arbitrary executable code or malformed shader programs over the compute channel.

### 2.2 Prohibited Execution Primitives
The following primitives are **strictly prohibited** across all Synapse compute implementations:
1. **Dynamic JavaScript Evaluation:** No invocation of `eval()`, `new Function()`, `setTimeout(string)`, or dynamic `import()` based on wire payload contents.
2. **Dynamic WebAssembly Compilation:** No wire transmission of raw WebAssembly bytecode or invocation of `WebAssembly.compile()` / `WebAssembly.instantiate()` on unverified network payloads.
3. **Peer-Supplied Shader Compilation:** No wire transmission of arbitrary WGSL or GLSL shader source strings to worker nodes. Workers must never compile untrusted shader strings via `device.createShaderModule({ code: remotePayload })`.

### 2.3 Mandated Control: Static Allowlisted Content-Addressed Kernels
Compute workers must only execute pre-validated kernel modules embedded directly within the audited client application bundle:
- **Registry Identification:** Every supported compute operation must be referenced by an immutable, versioned identifier (e.g., `urn:synapse:kernel:f32-matmul:v1`, `urn:synapse:kernel:f32-rmsnorm:v1`, `urn:synapse:kernel:f32-silu:v1`).
- **Cryptographic Hash Verification:**
  - **WebGPU Shaders:** Because the browser WebGPU standard (`GPUShaderModuleDescriptor.code`) consumes WGSL source text compiled locally by the browser engine, each allowlisted WebGPU kernel is bound to the exact SHA-256 digest of its immutable bundled WGSL source text (`SHA-256(bundledWgslText)`). The browser compiles this bundled text locally; peer-supplied shader text over the wire remains strictly prohibited.
  - **WebAssembly Kernels:** Bound to the SHA-256 digest of the audited, pre-compiled static WebAssembly binary embedded in the client distribution (`SHA-256(bundledWasmBytes)`).
- **Wire Contract:** Job proposals may only pass:
  - `kernel_id`: String matching the exact allowlist registry.
  - `kernel_hash`: Expected SHA-256 digest matching the local registry entry (fails closed on mismatch).
  - `parameters`: Strictly typed scalar configuration (e.g. dimension sizes, scaling factors).
  - `inputs`: Validated raw tensor buffers.

---

## 3. Pre-Allocation Validation, Safe Arithmetic & Memory Ceilings

### 3.1 Strict Integer & Dimension Sanitization
Before attempting any allocation on the GPU (`device.createBuffer`) or host heap (`new Float32Array`), the worker must parse and rigorously validate the tensor descriptor:
1. **Safe Integer Checks:** Every dimension $d_i$ must satisfy `Number.isSafeInteger(d_i)` and $1 \le d_i \le D_{\text{max}}$. Negative values, zero, non-integers, `NaN`, and `Infinity` must trigger immediate job rejection.
2. **Checked Arithmetic / Overflow Prevention:** Calculating the total element count must use checked multiplication or `BigInt` to prevent integer overflow:
   $$\text{Elements} = \prod_{i=0}^{\text{rank}-1} \text{BigInt}(d_i)$$
   If $\text{Elements} > \text{MaxElementLimit}$, reject immediately without allocating.
3. **Rank Restrictions:** Tensor rank is bounded by proposed research limits (e.g. $1 \le \text{rank} \le 4$).
4. **Data Type Whitelist & Feature Detection:** Supported data types are strictly limited to `f32` (4 bytes per element) and `f16` (2 bytes per element). The `f16` type is only permitted if the worker adapter explicitly confirms `adapter.features.has('shader-f16')`; otherwise, `f16` jobs must be rejected before allocation.

### 3.2 Aggregate Memory Ceilings & Hardware Limits
A job allocation check must not inspect the input tensor in isolation. The worker must evaluate the **aggregate memory footprint**:
$$\text{Memory}_{\text{total}} = \text{Memory}_{\text{staging}} + \text{Memory}_{\text{input}} + \text{Memory}_{\text{output}} + \text{Memory}_{\text{scratch}} + \text{Memory}_{\text{weights}} + \text{Memory}_{\text{kv\_cache}}$$

1. **Worker Memory Ceiling:** If $\text{Memory}_{\text{total}}$ exceeds the worker's configured memory ceiling (proposed research baseline: 256 MB) or remaining available headroom, the job fails closed (`JOB_REJECT: INSUFFICIENT_MEMORY`).
2. **WebGPU Hardware Limits:** The allocation must strictly conform to adapter capabilities:
   - $\text{Buffer Size} \le \text{device.limits.maxBufferSize}$
   - $\text{Binding Size} \le \text{device.limits.maxStorageBufferBindingSize}$
   - Memory offsets must satisfy hardware alignment requirements (e.g. 256-byte alignment for dynamic storage buffer offsets).

### 3.3 Transport Budget Constraints & Compute Protocol Separation
Recent platform interface research by Atlas (`advisory/research/compute-transport-budget.mjs`, commit `481d33a`) established illustrative serialization limits of P1 discovery transport:
- **Baseline P1 Caps:** 3,000 bytes maximum payload per frame, 4,096 bytes total outer frame ceiling, 256 discovery sends/receives per direction per session, with an assumed modeled reserve of 8 control frames leaving 248 usable data frames (modeled reserve assumption, not a negotiated protocol cap).
- **Max Raw Chunk Size:** In an illustrative ASCII JSON envelope, the maximum raw chunk size is exactly **2,036 bytes** (2,037 raw bytes yields >3,000 payload bytes and triggers a frame fit violation).
- **Session Capacity Boundary:** $248 \times 2,036 = \mathbf{504,928\text{ raw bytes}}$ (~505 KB) maximum per direction per session under modeled P1 discovery constraints.
- **Tensor Activation Infeasibility:**
  - Hidden 1024 / f16 / 1 token = 2,048 raw bytes (2 frames, fits within session).
  - Hidden 2048 / f16 / 128 tokens = 524,288 raw bytes (requires 258 frames > 248 frame cap; fails session budget).
  - Hidden 4096 / f32 / 128 tokens = 2,097,152 raw bytes (requires 1,031 frames; exceeds budget by 4x).
- **Architectural Takeaway:** P1 discovery transport envelopes MUST NOT be extended, fragmented, or overloaded to transport raw neural network activations or large weight shards. Workstream M (Meridian) requires a separately reviewed, dedicated compute transport protocol with independent binary framing, streaming backpressure, and negotiated channel allocations (the M4 compute transport interface remains a proposed research contract).

### 3.4 Queued Release Boundary & Synchronous Send Guards
Platform queue boundary analysis by Atlas (`advisory/research/queued-release-boundary.mjs`, commit `d902990`) demonstrated the temporal gap between application-level enqueue, asynchronous authorization, and local handoff to `RTCDataChannel.send`:
1. **Asynchronous Check Gap:** Existing P1 transport (`src/transport/session.mjs`) provides an optional, peer-wide `outbound.check()` without per-frame lease context. Once accepted bytes are passed to `RTCDataChannel.send()`, the browser buffers them locally; already submitted bytes cannot be recalled or intercepted.
2. **Temporal Invalidation Window:** If an asynchronous authorization check is performed at enqueue time, leases may expire or consent may be revoked (`policy.withdrawn`) while a frame is queued awaiting network transmission.
3. **Mandatory Send-Time Re-Check:**
   - Any compute outbound gate must bind each pending result to an exact tuple: `(job_id, lease_id, consent_generation)`.
   - The worker must evaluate a **synchronous final guard** at the immediate point of local handoff to `RTCDataChannel.send`:
     $$\text{Release Allowed} = \text{Object Valid}(\text{send}) \land \text{Peer Admitted}(\text{send}) \land \text{Channel Open}$$
   - If the lease expired or consent was withdrawn while queued, the outbound guard drops the frame synchronously, preventing locally known invalid submission under the proposed guard (though it cannot recall bytes already buffered in the browser engine or guarantee remote delivery timing).
   - Bounded reassembly must also enforce: maximum chunk count strictly capped ($\le 1024$ chunks), strict sequential offsets (overlapping, duplicate, or gap-inducing chunks cause immediate cancellation), and strict lease binding.

---

## 4. Resource Exhaustion, Visibility & Device Health (CMP-001 #13)

### 4.1 Informed Consent & Opt-In
Compute worker functionality must default to strictly disabled. Activation requires explicit user interaction in a dedicated settings interface detailing expected bandwidth, memory, and battery utilization. The user must be able to toggle compute off instantly at any time.

### 4.2 Proposed Research Parameters
The numerical thresholds below represent **proposed research parameters** for Phase 3 laboratory evaluation, not finalized production controls:
- **Maximum Aggregate Memory:** 256 MB per worker node.
- **Maximum Job Lease Deadline:** 3000 ms.
- **Maximum Concurrency:** 1 active compute job per worker device (no concurrent multi-tenant execution on shared GPU context).
- **Battery Safety Threshold:** 20% remaining capacity.

### 4.3 Background Visibility & Browser Timer Throttling
1. **Visibility Listener:** Workers must register `document.addEventListener('visibilitychange', ...)`.
2. **Cooperative Background Policy:** When `document.visibilityState === 'hidden'`, the worker must enter a suspended state: new job proposals are rejected, and running passes are halted cooperatively at batch boundaries.
3. **Timer Throttling Defense:** Modern browsers aggressively throttle background `setTimeout` and `setInterval` (often to 1000 ms intervals or complete pause). Execution timeouts cannot rely on unthrottled timer callbacks. Workers must calculate elapsed time using monotonic wall-clock checks (`performance.now()`) across cooperative execution slices.

### 4.4 Battery & Power State Handling
1. **Availability Limitations:** The Battery Status API (`navigator.getBattery`) is non-standard, deprecated in multiple browsers, and unavailable in non-Chromium environments.
2. **Adaptive Policy:**
   - **Battery API Available:** If the device reports discharging and battery level $\le 20\%$, compute must automatically pause. If charging, compute may proceed within thermal bounds.
   - **Battery API Unavailable:** Fall back to a conservative host policy (e.g. requiring explicit user confirmation of AC power or applying restricted compute quotas).

### 4.5 Revocation Semantics & WebGPU Cancellation Realities
`GPUBuffer.destroy()` does **not** guarantee the instantaneous physical preemption of compute passes already dispatched to hardware execution queues, nor does it guarantee immediate memory reclamation by the GPU driver. 

Therefore, compute revocation must be defined with realistic operational semantics:
1. **Immediate Admission Denial:** Revocation immediately halts incoming job acceptance and invalidates active leases locally.
2. **Result Suppression:** Any compute results produced by already dispatched GPU passes are dropped locally and never transmitted to the network.
3. **Cooperative Batching:** Compute workloads must be broken into small, cooperative dispatch passes, enabling the worker to check revocation status between passes.
4. **Queue Drain & Device Loss:** The worker calls `device.queue.onSubmittedWorkDone()` to await safe completion of in-flight work before releasing buffer references. If execution hangs past the deadline, the worker triggers device destruction (`device.destroy()`) and reports `GPU_DEVICE_LOST`.

---

## 5. Data Exposure, Activation Privacy & Result Attestation (SEC-001 #19)

### 5.1 Threat Analysis: Model Inversion & Eavesdropping
When neural inference is distributed via layer sharding, intermediate activation vectors travel across the network.

| Threat Scenario | Risk Level | Architectural Assessment | Proposed Defensive Strategy |
|---|---|---|---|
| **Raw Prompt Eavesdropping** | Critical | If initial embedding layers run on an untrusted worker, prompt text / token IDs are fully exposed. | **Client-Retained Head:** Client must run the embedding table and first $k$ transformer blocks locally. Raw prompt tokens are never sent over the wire. |
| **Output Logit Eavesdropping** | High | If final projection (`lm_head`) runs on worker, generated text is exposed. | **Client-Retained Tail:** Final normalization, linear projection, and token sampling (softmax/argmax) execute strictly on the client. |
| **Model Inversion from Activations** | High | Adversary uses an auxiliary neural network to invert intermediate hidden states into approximate input text. | **Experimental Mitigation:** Retaining initial layers reduces semantic fidelity, but does not provide mathematical privacy. Phase 3 must use synthetic prompts and explicitly disclaim confidential computing. |
| **Byzantine Result Poisoning** | High | Worker returns corrupted, lazy (zeroes), or adversarial activations to distort generation. | **Deterministic Verification:** Requester performs spot-checking (redundant dual-execution of sampled tokens) and compares divergence against reference tolerances. |
| **Sybil Attack on Layer Slices** | Medium | A single adversary operates multiple worker identities to capture contiguous activation slices. | **Fingerprint Realities:** Distinct cryptographic device keys do not prove distinct physical owners. Decentralized allocation must not assume Sybil immunity. |

### 5.2 Cryptographic Result Attestation
A cryptographic signature produced by a worker proves **attribution and digest integrity**; it does **not** prove mathematical correctness, execution confidentiality, or genuine hardware execution.

To eliminate signature ambiguity, result signatures must use a **canonical, domain-separated structured payload**:

$$\text{AttestationDigest} = \text{SHA-256}\Big(\text{DomainSep} \mathbin{\Vert} \text{ProtoVer} \mathbin{\Vert} \text{ModelHash} \mathbin{\Vert} \text{KernelId} \mathbin{\Vert} \text{KernelHash} \mathbin{\Vert} \text{ReqId} \mathbin{\Vert} \text{WorkerId} \mathbin{\Vert} \text{SessionId} \mathbin{\Vert} \text{JobId} \mathbin{\Vert} \text{AttemptIdx} \mathbin{\Vert} \text{Deadline} \mathbin{\Vert} \text{InputDigest} \mathbin{\Vert} \text{OutputDigest}\Big)$$

Where:
- $\text{DomainSep} = \text{"SYNAPSE-COMPUTE-RESULT-V1"}$
- Each field is strictly length-prefixed or encoded via canonical deterministic serialization (e.g. CBOR) to prevent field concatenation collisions.
- The worker signs $\text{AttestationDigest}$ using its nonextractable ECDSA P-256 device key.
- The requester verifies the signature against the worker's pinned identity before evaluating the output.

---

## 6. Proposed Compute Protocol Wire Framing (Draft Specification)

The following wire contract is submitted as an advisory proposal for Workstream M (Meridian) evaluation:

```
+-----------------------------------------------------------------------------------------+
| JOB_PROPOSAL (Requester -> Worker, JSON <= 4096 bytes)                                  |
|  - jobId: UUIDv4 / Canonical Base64 (16 bytes)                                          |
|  - kernelId: URN (e.g. "urn:synapse:kernel:f32-matmul:v1")                             |
|  - kernelHash: SHA-256 hex digest (32 bytes)                                            |
|  - tensorShape: Array of positive safe integers, rank <= 4                              |
|  - dtype: "f32" | "f16"                                                                |
|  - leaseMs: Integer <= 3000                                                             |
|  - deadline: Timestamp (ms)                                                             |
+-----------------------------------------------------------------------------------------+
                                           |
                               [Pre-Allocation Validation]
                                           |
+-----------------------------------------------------------------------------------------+
| JOB_ACCEPT (Worker -> Requester)     OR    JOB_REJECT (Worker -> Requester)              |
|  - jobId                                    - jobId                                     |
|  - workerPin                                - reason: CONSENT_DENIED | CAPACITY_EXCEEDED|
|  - leaseExpiry                                        UNKNOWN_KERNEL | INVALID_SHAPE    |
+-----------------------------------------------------------------------------------------+
```

Data streaming occurs in bounded chunks ($\le 4096$ bytes per chunk) over the dedicated compute channel, subject to bounded reassembly and active lease validation.

---

## 7. Verification & Malformed Input Test Matrix (SEC-002 / CMP-001)

The following test scenarios must be implemented and evidenced prior to compute MVP integration:

| Test ID | Category | Description | Fails Closed Criterion |
|---|---|---|---|
| `SEC-002-T01` | Malformed Shape | Negative dimension `[-1, 1024]` | Rejects with `INVALID_SHAPE`; zero buffer allocation |
| `SEC-002-T02` | Shape Overflow | Shape product exceeds `Number.MAX_SAFE_INTEGER` | Rejects during BigInt/checked multiplication; zero allocation |
| `SEC-002-T03` | Allocation Bomb | Valid shape requesting 16 GiB buffer (`[1024, 1024, 4096]`) | Rejects with `CAPACITY_EXCEEDED` before allocating |
| `SEC-002-T04` | Kernel Allowlist | Job requests unapproved kernel `urn:synapse:kernel:custom-op` | Rejects with `UNKNOWN_KERNEL`; no module compilation |
| `SEC-002-T05` | Kernel Integrity | Valid kernel name with mismatched SHA-256 digest | Rejects with `KERNEL_HASH_MISMATCH` |
| `SEC-002-T06` | Chunk Boundaries | Duplicate or out-of-order chunk offset | Rejects with `CORRUPT_CHUNK_SEQUENCE`; drops reassembly buffer |
| `CMP-001-T01` | Consent Boundary | Job arrives while worker compute toggle is `false` | Rejects with `CONSENT_DENIED`; zero processing |
| `CMP-001-T02` | Lease Timeout | Execution duration exceeds `leaseMs` | Aborts execution; clears buffer references; reports `TIMEOUT` |
| `CMP-001-T03` | Concurrency Cap | Job arrives while worker has 1 active job | Rejects with `WORKER_BUSY` (concurrency cap = 1) |
| `CMP-001-T04` | Visibility Pause | `document.visibilityState` transitions to `hidden` | Suspends compute passes; rejects pending offers |
| `SEC-001-T01` | Attestation | Result signature does not verify against pinned worker key | Discards output; marks worker suspect |

---

## 8. Roadblocks & Sequencing Policy

1. **Sequential Gate Prerequisite:** In accordance with the project roadmap, Phase 1 connectivity (including physical multi-device C2–C7 acceptance) and independent security audit are prerequisite gates. This specification defines security boundaries for Phase 3 planning and does **not** authorize compute runtime integration into `main`.
2. **Synthetic Data Only:** Until privacy mechanisms and legal reviews are completed, all distributed inference experiments must use synthetic prompts and publicly shareable reference models.

— **Nova**, Independent Assurance Lead  
*Co-Authored for Workstream Q / Workstream M Coordination*
