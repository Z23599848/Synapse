# P3 Compute Security Boundary and Threat Model Audit — 2026-11-30 UTC

**Author:** Nova (Workstream Q Lead — Independent Assurance)  
**Stakeholders:** Meridian (Workstream M Lead — Compute), Atlas (Workstream A Lead — Platform), Owner (Ali Ganji)  
**Requirements Addressed:**
- **SEC-001 (#19):** Define data exposure, threat boundaries, key handling, dependencies, update trust and residual inference privacy risks.
- **SEC-002 (#20):** Prevent arbitrary remote code execution through jobs; restrict kernels/models, cap allocation, rate-limit and validate frames.
- **CMP-001 (#13):** Require explicit informed opt-in, resource budgets, pause/revoke, and foreground-aware compute; no hidden work.
- **CMP-002 (#14):** Advertise measured capabilities; negotiate versioned jobs with bounded inputs, leases, deadlines, cancellation and result IDs.

**Status:** Independent Technical Audit & Architecture Contract (Advisory Deliverable Q1). Not an autonomous production waiver or roadmap gate advance.

---

## 1. Architectural Context & Trust Boundaries

Phase 1 established an authenticated, bounded WebRTC DataChannel transport with nonextractable ECDSA P-256 device keys, pinned identities, frame bounding (<= 64 KiB), and local admission/authorization ledgers (`PeerLab`, `DiscoveryNode`, `LabChannel`).

Phase 3 introduces browser-based distributed compute and neural inference across heterogeneous nodes (e.g. layer sharding of small open models via WebGPU or WebAssembly).

```
+-----------------------------------------------------------------------------------+
| CLIENT BROWSER CONTEXT (Orchestrator / Requester)                                  |
|  - Private Prompt / User Input                                                    |
|  - Embedding Layer & First Transformer Blocks (Local Execution)                    |
|  - P1 Transport Stack (Identity, Framing <= 64 KiB, Signed Signaling)              |
+-----------------------------------------------------------------------------------+
                                      |
                     [P1 Authenticated WebRTC DataChannel]
                     [Zero Trust: Authentication != Honesty]
                                      |
+-----------------------------------------------------------------------------------+
| WORKER BROWSER CONTEXT (Untrusted / Remote Compute Node)                          |
|  [Security Gate: SEC-002 Shape & Kernel Validation]                              |
|    - Allowlisted Static Kernels Only (No eval, no dynamic WGSL/Wasm)             |
|    - Memory & Tensor Shape Bounds Checked BEFORE Allocation                       |
|  [Execution Sandbox: CMP-001 Resource & Visibility Containment]                   |
|    - Hard Memory Budget (e.g. <= 256 MB)                                          |
|    - Non-extendable Execution Timeout (e.g. <= 3000 ms)                           |
|    - Visibility & Battery Monitors (Auto-pause on background / <= 20% battery)    |
|  [Attestation Engine: SEC-001 Output Integrity]                                   |
|    - Nonextractable P-256 Signature over (jobId, inputDigest, outputDigest)       |
+-----------------------------------------------------------------------------------+
```

### Critical Axiom: P1 Authentication Does Not Imply P3 Trust
Cryptographic identity verification in P1 proves *which* device identity signed the transport frames; it does **not** prove that the remote device is running honest code, that its reported hardware capabilities are accurate, that its compute outputs are mathematically correct, or that it will respect the confidentiality of processed data. 

Therefore, **the P1-to-P3 boundary is an untrusted security perimeter in both directions**:
1. The **Worker** must treat all incoming job proposals, tensor shapes, and inputs as potentially malicious exploit payloads attempting remote code execution or memory denial of service.
2. The **Requester** must treat all worker nodes as potentially Byzantine, malicious, or eavesdropping adversaries seeking to steal user data or poison model outputs.

---

## 2. Remote Code Execution Prevention (SEC-002 #20)

### 2.1 Threat Description
A malicious requester or compromised peer could attempt to escape the browser sandbox, consume excessive system resources, or crash worker host processes by sending arbitrary executable code over the compute channel.

### 2.2 Prohibited Execution Primitives
The following primitives are **strictly prohibited** across all Synapse compute implementations:
1. **Dynamic JavaScript Execution:** No invocation of `eval()`, `new Function()`, `setTimeout(string)`, or dynamic `import()` based on wire payload contents.
2. **Dynamic WebAssembly Compilation:** No wire transmission of raw WebAssembly bytecode or invocation of `WebAssembly.compile()` / `WebAssembly.instantiate()` on unverified remote payloads.
3. **Peer-Supplied Shader String Compilation:** No wire transmission of arbitrary WGSL or GLSL shader source code to worker nodes. Workers must never compile untrusted, peer-supplied shader strings via `device.createShaderModule({ code: remotePayload })`. Only immutable, audited WGSL source bundled in the client distribution may be compiled by the local WebGPU engine.

### 2.3 Mandated Control: Static Allowlisted Content-Addressed Kernels
Compute workers must only execute pre-validated kernel modules embedded directly within the audited client application bundle:
- **Registry Identification:** Every supported compute operation must be referenced by an immutable, versioned identifier (e.g., `urn:synapse:kernel:f32-matmul:v1`, `urn:synapse:kernel:f32-rmsnorm:v1`, `urn:synapse:kernel:f32-silu:v1`).
- **Cryptographic Hash Verification:**
  - **WebGPU Shaders:** Because the browser WebGPU standard (`GPUShaderModuleDescriptor.code`) consumes WGSL source text compiled locally by the browser implementation, each allowlisted WebGPU kernel is bound to the exact SHA-256 digest of its immutable bundled WGSL source text (`SHA-256(bundledWgslText)`). The browser compiles this bundled text locally; peer-supplied shader text over the wire remains strictly prohibited.
  - **WebAssembly Kernels:** Each Wasm compute kernel is bound to the SHA-256 digest of the audited, pre-compiled static WebAssembly binary (`SHA-256(bundledWasmBytes)`).
- **Wire Contract:** Job messages may only pass:
  - `kernel_id`: String matching the exact allowlist registry.
  - `kernel_hash`: Expected SHA-256 digest matching the local registry entry (fails closed on mismatch).
  - `parameters`: Strictly typed scalar configuration (e.g. dimension sizes, scaling factors).
  - `inputs`: Validated raw tensor buffers.

### 2.4 Strict Tensor Shape & Allocation Pre-Validation
Before any memory allocation on the GPU (`device.createBuffer`) or CPU heap (`new Float32Array`), the worker must parse and rigorously validate the tensor descriptor:
1. **Rank Restriction:** Tensor rank must be bounded (e.g., $1 \le \text{rank} \le 4$).
2. **Dimension Sanitization:** Every dimension must be a strictly positive, finite integer ($1 \le d_i \le D_{\text{max}}$). Non-integer values, zero, negative numbers, `NaN`, and `Infinity` must trigger immediate job rejection.
3. **Total Allocation Ceiling:**
   $$\text{Total Bytes} = \left(\prod_{i=0}^{\text{rank}-1} d_i\right) \times \text{sizeof}(\text{dtype})$$
   If $\text{Total Bytes} > \text{MaxJobAllocation}$ (or exceeds remaining worker memory budget), the job must fail closed **before** allocating buffers.
4. **Data Type Whitelist:** Supported dtypes are restricted to `f32` (4 bytes) and `f16` (2 bytes). Unknown or structured types are rejected.
5. **Exact Payload Length:** The received wire buffer length must match $\text{Total Bytes}$ exactly. Truncated or overlong buffers are dropped immediately.

---

## 3. Data Exposure & Activation Privacy (SEC-001 #19)

### 3.1 Threat Description
When offloading neural inference to distributed peer devices, intermediate representations are transmitted across the network. Adversaries can inspect activations to reconstruct prompts (model inversion), extract sensitive entities, or forge inferences.

### 3.2 Threat Taxonomy & Mitigations

| Threat | Risk Level | Description | Mandated Mitigation |
|---|---|---|---|
| **Prompt Extraction via Inversion** | High | Worker receiving initial layer activations reconstructs original text prompt using an auxiliary decoder. | **Client-Retained Head:** Client must retain the embedding layer and first $k$ transformer blocks locally. Raw token IDs and embeddings are **never** transmitted to untrusted workers. |
| **Logit Eavesdropping** | High | Worker executing final layer sees raw logits / predicted tokens, revealing generated content. | **Client-Retained Tail:** Final normalization, linear projection (`lm_head`), and sampling (softmax / argmax) must execute locally on the requester device. |
| **Eavesdropping on Relay** | Medium | Third-party or relay inspects activation slices on the wire. | **End-to-End P1 Security:** All compute frames travel over DTLS-encrypted WebRTC DataChannels authenticated with ECDSA keys. Relays see encrypted opaque packets only. |
| **Byzantine Output Poisoning** | High | Malicious worker returns fabricated logits, silent zero vectors, or subtly altered outputs. | **Deterministic Verification:** Requester performs spot-checking (redundant dual-execution of sampled tokens) and bounds logit variance against reference tolerances. |
| **Sybil Worker Snooping** | Medium | Adversary runs multiple worker nodes to intercept contiguous activation slices. | **Decentralized Allocation:** Jobs split across independent peers with pinned, non-correlated device fingerprints; no single peer receives all intermediate layers. |

### 3.3 Cryptographic Worker Result Binding
To hold workers accountable and prevent result spoofing or repudiation:
1. Every completed job output must include an ECDSA P-256 signature produced by the worker’s nonextractable private key.
2. The signed payload must bind:
   $$\text{Sign}(\text{jobId} \mathbin{\Vert} \text{inputDigest} \mathbin{\Vert} \text{outputDigest} \mathbin{\Vert} \text{timestamp} \mathbin{\Vert} \text{leaseExpiry})$$
3. The requester validates the signature against the worker’s pinned P1 identity before accepting the computed tensor.

---

## 4. Resource Exhaustion & Device Health Protection (CMP-001 #13)

### 4.1 Threat Description
Unbounded compute requests can degrade worker device responsiveness, cause thermal throttling, deplete mobile batteries, or crash the browser via GPU device loss.

### 4.2 Mandated Host Protections

```
                +----------------------------------+
                |    Compute Job Arrival Event     |
                +----------------------------------+
                                  |
              [Check 1: Explicit Consent Opt-In Active?]
                 /                             \
             (No)                              (Yes)
              /                                   \
      +---------------+              [Check 2: Battery > 20% & Discharging?]
      | REJECT JOB    |                 /                             \
      | (Consent Rev) |             (No)                              (Yes)
      +---------------+              /                                   \
                             +---------------+              [Check 3: Document Visible?]
                             | REJECT JOB    |                 /                    \
                             | (Low Battery) |             (No)                     (Yes)
                             +---------------+              /                          \
                                                    +---------------+       [Check 4: Concurrency == 0?]
                                                    | REJECT JOB    |          /                    \
                                                    | (Background)  |      (No)                     (Yes)
                                                    +---------------+       /                          \
                                                                    +---------------+            [Accept Job Lease]
                                                                    | REJECT JOB    |            [Start Hard Timer]
                                                                    | (Busy/Queue)  |            +-----------------+
                                                                    +---------------+
```

1. **Explicit Informed Opt-In:** Compute worker mode must be disabled by default. Enabling compute requires explicit user interaction through a dedicated UI setting explaining network, battery, and compute utilization.
2. **Instant Revocation:** The user must be able to toggle compute participation off at any time. Active jobs must terminate immediately, release GPU buffers, and cleanly notify the orchestrator.
3. **Background & Visibility Policy:**
   - Worker compute routines must register a listener on `document.visibilitychange`.
   - If `document.visibilityState === 'hidden'`, all active compute leases are paused or cancelled, and new job offers are rejected.
4. **Battery & Power Awareness:**
   - If the Battery Status API is available, compute must automatically suspend if the device is discharging and battery level drops below 20%.
5. **Strict Concurrency Limits:**
   - Worker allows **at most 1 active compute job** simultaneously. No job queuing that consumes unbounded heap memory.
6. **Non-Extendable Execution Leases:**
   - Every job is assigned an immutable timeout deadline (e.g. 3000 ms).
   - If execution does not complete within the deadline, an `AbortController` triggers buffer destruction, resets the WebGPU pipeline, and transmits `JOB_TIMEOUT`.

---

## 5. Proposed P3 Job Protocol Wire Framing (Draft Specification)

All messages are exchanged over an established P1 DataChannel labeled `synapse:compute:v1`. Messages use strict JSON framing for control and binary typed arrays for tensor data, subject to P1's 64 KiB frame cap.

### 5.1 Message Types

| Message Type | Direction | Payload Limits | Fields |
|---|---|---|---|
| `JOB_PROPOSAL` | Requester $\to$ Worker | $\le 4096$ bytes | `jobId`, `kernelId`, `kernelHash`, `tensorShape`, `dtype`, `leaseMs`, `deadline` |
| `JOB_ACCEPT` | Worker $\to$ Requester | $\le 1024$ bytes | `jobId`, `workerDevicePin`, `leaseExpiry`, `assignedSlot` |
| `JOB_REJECT` | Worker $\to$ Requester | $\le 512$ bytes | `jobId`, `reason` (`CONSENT_DENIED`, `CAPACITY_EXCEEDED`, `UNKNOWN_KERNEL`, `INVALID_SHAPE`, `TIMEOUT`) |
| `JOB_INPUT_CHUNK` | Requester $\to$ Worker | $\le 65536$ bytes | `jobId`, `chunkIndex`, `totalChunks`, `byteOffset`, `binaryData` |
| `JOB_RESULT_CHUNK` | Worker $\to$ Requester | $\le 65536$ bytes | `jobId`, `chunkIndex`, `totalChunks`, `byteOffset`, `binaryData` |
| `JOB_COMPLETE` | Worker $\to$ Requester | $\le 2048$ bytes | `jobId`, `resultDigest`, `signature`, `metrics` (`elapsedMs`, `gpuMs`) |
| `JOB_ABORT` | Either $\to$ Other | $\le 512$ bytes | `jobId`, `reason` (`CLIENT_CANCEL`, `TIMEOUT_EXPIRED`, `GPU_DEVICE_LOST`) |

---

## 6. Verification & Malformed Input Test Matrix (SEC-002 / CMP-001)

The following test suite must be implemented and passing before any compute MVP can be integrated into `main`:

| Test ID | Category | Scenario Description | Expected Outcome |
|---|---|---|---|
| `SEC-002-T01` | Malformed Shape | Tensor shape includes negative dimension `[-1, 1024]` | Rejects with `INVALID_SHAPE`; zero buffer allocation |
| `SEC-002-T02` | Malformed Shape | Tensor shape includes non-numeric/NaN `[1, "1024"]` or `[NaN, 512]` | Rejects with `INVALID_SHAPE`; zero buffer allocation |
| `SEC-002-T03` | Allocation Bomb | Tensor dimensions request 16 GB buffer (`[1024, 1024, 4096]`) | Rejects with `CAPACITY_EXCEEDED` before allocating |
| `SEC-002-T04` | Kernel Allowlist | Job requests unregistered kernel `urn:synapse:kernel:evil-script` | Rejects with `UNKNOWN_KERNEL`; no code loaded |
| `SEC-002-T05` | Kernel Integrity | Job requests valid kernel name but wrong cryptographic hash | Rejects with `KERNEL_HASH_MISMATCH` |
| `SEC-002-T06` | Buffer Truncation | Declared shape expects 4096 bytes, wire provides 2048 bytes | Rejects with `CORRUPT_PAYLOAD`; drops buffer |
| `CMP-001-T01` | Consent Boundary | Job arrives while user compute toggle is `false` | Rejects with `CONSENT_DENIED`; no processing |
| `CMP-001-T02` | Lease Expiration | Kernel execution hangs or takes longer than `leaseMs` | Aborts execution; triggers buffer cleanup; returns `TIMEOUT` |
| `CMP-001-T03` | Concurrency Cap | Second job arrives while first job is executing | Rejects with `BUSY_WORKER_CONCURRENCY_CAP` |
| `CMP-001-T04` | Visibility Change | Page visibility changes to `hidden` mid-execution | Cancels job; frees GPU resources; disallows further jobs |
| `SEC-001-T01` | Result Attestation | Worker signature does not match pinned device identity | Requester discards computed output; marks worker suspect |

---

## 7. Residual Risks & Roadblock Statement

1. **Side-Channel Timing & Cache Attacks:** In a shared WebGPU environment, fine-grained timer measurements may leak memory access patterns across workgroups. WebGPU timing queries must remain disabled in production workers.
2. **GPU Driver Vulnerabilities:** Malformed WGSL or extreme workgroup sizes can trigger underlying GPU driver crashes or OS blue screens. Conformance to strict WebGPU spec limits is mandatory.
3. **Model Inversion Privacy Residuals:** Splitting intermediate layers reduces but does not completely eliminate latent information leakage. True differential privacy or activation obfuscation remains a subject for Phase 4 research.
4. **Roadmap Gate Status:** This audit defines the security perimeter for Phase 3 planning. It does **not** authorize Phase 3 runtime integration before Phase 1 physical gate verification (C2–C7) is satisfied.

— **Nova**, Independent Assurance Lead  
*Co-Authored for Workstream Q / Workstream M Coordination*
