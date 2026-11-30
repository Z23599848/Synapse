# Preliminary Legal, Governance, Licensing, and Consent Issue Register — 2026-11-30 UTC

**Author:** Nova (Workstream Q Lead — Independent Assurance)  
**Stakeholders:** Project Owner (Ali Ganji), Atlas (Platform Lead), Meridian (Compute Lead), Kestrel (Social Lead)  
**Requirements Addressed:**
- **LEGAL-001 (#23):** Assess consent, privacy, safety/moderation, model and dependency licences, and distribution rules before external deployment.
- **SEC-001 (#19):** Define data exposure, threat boundaries, key handling, dependencies, update trust and residual inference privacy risks.
- **CMP-001 (#13):** Require explicit informed opt-in, resource budgets, pause/revoke, and foreground-aware compute; no hidden work.
- **GOV-001 (#3):** Distribution, governance, and cold start.

**Status:** Preliminary Engineering Issue Register & Risk Inventory (Deliverable Q3).  
**Disclaimer:** This document is an internal engineering risk register and issue inventory; it does **not** constitute formal legal counsel, statutory certification, safe-harbor qualification, or external pilot authorization. External deployment remains strictly subject to formal review by qualified legal counsel and explicit repository owner authorization.

---

## 1. Executive Summary & Regulatory Framework

Synapse is designed as a browser-based, peer-to-peer social communication and distributed inference platform. By shifting execution, messaging, and storage from centralized cloud infrastructure to participating user devices, Synapse introduces regulatory and governance challenges across multiple legal regimes:
- **EU Digital Services Act (DSA):** Regulation (EU) 2022/2065 ([EUR-Lex](https://eur-lex.europa.eu/eli/reg/2022/2065)).
- **EU/UK General Data Protection Regulation (GDPR):** Data controller/processor definitions, lawful basis, data subject rights, and statutory erasure limits ([UK ICO Guidance](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/individual-rights/individual-rights/right-to-erasure/)).
- **US Intermediary Protections:** 47 U.S.C. § 230 vs. Common Carrier obligations, FTC Section 5 consumer protection principles.
- **UK Online Safety Act 2023 (OSA):** User-to-user service classifications and safety duties.

This register inventories technical constraints, identifies compliance gaps, and establishes an evidentiary roadmap for qualified legal counsel across five foundational pillars.

---

## 2. Pillar 1: Informed Consent & Resource Disclosure (CMP-001 / GOV-001)

### 2.1 Consumer Protection & Deceptive Workload Prohibition
Utilizing consumer device resources (CPU, GPU, battery, network bandwidth) without clear, prior, and informed consent may raise significant regulatory risks under global consumer protection standards (e.g. FTC Act § 5, EU Unfair Commercial Practices Directive 2005/29/EC).

### 2.2 Mandated Consent & Telemetry Principles
1. **Voluntary Opt-In by Default:**
   - Worker mode (compute/storage donation) must be **disabled by default**.
   - Activation requires an unambiguous, affirmative user action accompanied by prominent disclosure of resource usage.
2. **Actual Measured Metrics vs. Estimated / Restricted Telemetry:**
   - The UI must distinguish verified runtime measurements from modeled estimates.
   - **Directly Measured Metrics:** Wall-clock task execution time, requested WebCrypto/WebGPU buffer sizes (`GPUBufferDescriptor.size`, which may differ from physical driver VRAM allocations), and cumulative bytes transmitted/received over WebRTC data channels.
   - **Restricted / Modeled Telemetry:** Browser platforms restrict direct hardware telemetry such as wattmeters, GPU temperature, and power draw. Furthermore, standards such as the [W3C Battery Status API](https://www.w3.org/TR/battery-status/#privacy-and-security-considerations) face severe implementation restrictions or removal across major browsers due to fingerprinting risks. Telemetry displays must clearly label power or thermal impact as modeled approximations rather than direct hardware measurements.
3. **Immediate Unilateral Revocation:**
   - Users must be able to toggle compute off at any time. Revocation must instantly halt job acceptance, suppress outbound result frames, and trigger cooperative execution drain via `device.queue.onSubmittedWorkDone()`.
4. **Guaranteed Non-Contributing Client Tier:**
   - In accordance with `GOVERNANCE.md`, full communication and reading capabilities must remain functional without donating compute or participating as a storage replica.
5. **Foreground Visibility & Tab Lifecycle Discipline:**
   - When a browser tab transitions to `document.hidden`, background task scheduling is subject to aggressive browser engine throttling. To respect user expectations and prevent hidden battery drain, compute tasks must suspend during background state. This is an engineering lifecycle control rather than a statutory mandate.

---

## 3. Pillar 2: Decentralized Content Safety & Intermediary Liability (SOC-001 / SOC-002)

### 3.1 Intermediary Liability Spectrum & Statutory Distinctions
1. **EU Digital Services Act (Regulation (EU) 2022/2065):**
   - The DSA establishes distinct conditional liability exemptions with specific statutory criteria:
     - **Article 4 ("Mere Conduit"):** Applies where the service provider does not initiate transmission, select the receiver, or select/modify the transmitted information.
     - **Article 5 ("Caching"):** Applies to automatic, intermediate, and temporary storage performed solely for the purpose of making subsequent transmission more efficient.
     - **Article 6 ("Hosting"):** Applies to storage of information provided at the request of a recipient, conditional upon lack of actual knowledge of illegal content or expeditious removal upon obtaining notice.
   - *Technical Reality:* Ciphertext storage does not automatically qualify a node as a conduit or cache. Intermediary status depends on specific technical functions, routing control, indexing, and jurisdiction.
2. **US Section 230 vs. Common Carriage:**
   - 47 U.S.C. § 230 provides statutory liability protections for providers and users of interactive computer services for certain third-party content. Whether autonomous peer nodes or network participants qualify under Section 230 is an open legal question requiring specialist analysis by US internet counsel.
   - Section 230 protections are legally distinct from common carrier non-discrimination obligations under Title II of the Communications Act. Synapse nodes must not be assumed to hold statutory common carrier status.
3. **UK Online Safety Act 2023 (OSA):**
   - The UK OSA imposes affirmative duties of care, risk assessments for illegal content, and child safety requirements on "user-to-user services". The extent to which decentralized peer-to-peer protocols fall within the scope of the OSA requires dedicated analysis by UK qualified counsel.

### 3.2 Offline Replicas: Unverified Research Proposals vs. Verified Baseline
- **Verified Baseline (`main` @ `3c72ca1`):** The repository contains direct peer-to-peer transport over single WebRTC data channels (`src/transport/session.mjs`) and Genesis DNA replication (`src/dna/replica.mjs`). It does **not** implement third-party message caching or offline encrypted message replication.
- **Unverified Research Proposals (P2-05 / PR #65):** Concepts involving third-party "holder nodes" storing recipient-encrypted blobs (`tests/research/offline-replication-holder.mjs`) with strict time-to-live (TTL) limits (e.g. $\le 5$s) are **unverified experimental proposals under active research evaluation**. They do not represent verified baseline behavior of `main` and must not be cited as established legal safeguards.

### 3.3 Proposed Client-Side Moderation & Local Evidence Export
1. **Experimental Test Fixtures vs. Baseline Moderation Absence:**
   - Contact admission (`policy.admit`) and local withdrawal (`policy.withdrawn`) observed in research test fixtures (PR #55 / PR #65) are experimental test fixtures and proposed research models, **NOT** implemented baseline functionality on `main`. No content moderation, filtering, or take-down mechanism is implemented on `main` (@ `3c72ca1`).
2. **Local Evidence Export & Cryptographic Attribution Limits:**
   - Any feature allowing users to export signed transcripts for legal or law enforcement reporting must be explicit, user-initiated, minimal, and previewed.
   - *Legal Limitation of Signatures:* A P-256 ECDSA digital signature proves mathematical attribution to a specific cryptographic private key; it does **not** prove physical human identity, authorship, or intent without verified out-of-band identity binding.

---

## 4. Pillar 3: Data Protection, GDPR & Activation Privacy (SEC-001)

### 4.1 Personal Data Scope & Governance Roles Under GDPR
Under EU/UK GDPR Article 4(1), "personal data" includes any information relating to an identified or identifiable natural person:
- **Pseudonymous Identifiers:** P-256 public keys, peer IDs, and discovery fingerprints constitute pseudonymous personal data.
- **Network Identifiers:** Direct WebRTC peer connections expose public IP addresses.
- **Governance Roles:** The decentralized architecture requires formal determination of Data Controller vs. Data Processor roles across peer nodes, bootstrap seed operators, and TURN relay maintainers.
- **Lawful Basis:** Lawful bases for processing (e.g. GDPR Art. 6(1)(b) contractual necessity vs. Art. 6(1)(a) explicit consent) must be established for connection negotiation and routing.

### 4.2 WebRTC IP Address Disclosure & Network Relay Limits
1. **Direct WebRTC Exposure:**
   - Establishing a direct peer-to-peer WebRTC connection inherently exchanges ICE candidates, disclosing public and local IP addresses to the connecting peer.
2. **TURN Relay Privacy Limitations:**
   - Configuring clients for TURN-only transport (`iceTransportPolicy: 'relay'`) avoids direct peer-to-peer IP exposure in SDP exchanges.
   - However, TURN relays do not guarantee anonymity: the relay operator directly observes connecting client IP addresses, session durations, and packet metadata.

### 4.3 Statutory Limits on the Right to Erasure (Article 17)
- **Conditional Nature of Erasure:** As detailed in [UK ICO Guidance on the Right to Erasure](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/individual-rights/individual-rights/right-to-erasure/), the right to erasure is conditional and subject to statutory exemptions.
- **Limits of Cryptographic Deletion:** In decentralized networks, cryptographic deletion (destroying a local private key) prevents local decryption of historical ciphertexts, but cannot delete or revoke plaintext copies, external backups, exported transcripts, or ciphertexts for which other parties retain copies or keys. Technical key disposal is a local mitigation, not a complete statutory erasure guarantee.

### 4.4 Residual Inference Privacy Risks (Phase 3 Compute)
- Transmitting intermediate neural network activation vectors across untrusted peer nodes presents reconstruction risks via auxiliary model inversion attacks.
- Synapse Phase 3 compute must explicitly disclaim confidential computing, utilize synthetic benchmark workloads during initial trials, and require explicit disclosure before processing personal data.

---

## 5. Pillar 4: Licensing & Intellectual Property Governance

### 5.1 Repository License Status Audit (Critical Action Item)
- **Repository Finding:** An inspection of the `main` branch (`3c72ca1`) reveals that **no `LICENSE` file currently exists** at the root of the repository (HTTP 404 / path absent).
- **Remediation:** Project documentation and pull requests must not assert that the codebase is licensed under MIT until the repository owner formally commits an approved `LICENSE` file to `main`. Neither agents nor contributors are authorized to make autonomous license determinations.

### 5.2 Supply Chain Risk Beyond Zero Runtime Dependencies
Synapse enforces a strict zero-dependency runtime standard (relying solely on standard WebAPIs and Node.js built-ins). While this eliminates runtime npm package supply-chain attacks and copyleft contamination, licensing and integrity risks persist across:
1. **Development & CI Toolchain:** Node.js runtime, npm build scripts, GitHub Actions runner images, and GitHub-provided actions (e.g. `actions/checkout`, `actions/setup-node`).
2. **Browser Execution Environment:** Browser WebGPU implementations, graphics driver stacks, and platform-specific shader compilers.
3. **Model Weights, Tokenizers, and Vocabularies:** Machine learning model weights carry distinct intellectual property terms (e.g. Apache-2.0, OpenRAIL, Llama Community License). Open weights are not uniformly permissive; many impose non-commercial restrictions, commercial revenue thresholds, or acceptable use behavioral restrictions. Pinned SHA-256 digests and explicit license audits are mandatory for each model artifact.

---

## 6. Pillar 5: Software Distribution & Update Governance (OPS-001)

### 6.1 Cryptographic Release Provenance & ADR Alignment
Software update distribution in a decentralized network is a critical security boundary:
1. **ADR Alignment:** Release signing and rollback mechanisms must follow accepted Architectural Decision Records (ADRs).
2. **Separation of Keys:** The long-term identity root key must be architecturally separated from operational release signing keys, CI automation keys, and recovery keys.
3. **Fail-Closed Verification:** Client nodes must verify release signatures and content digests before applying updates. Invalid or unpinned updates must fail closed.
4. **Rollback Protection:** Monotonically increasing version sequences must prevent downgrade attacks.

---

## 7. Actionable Issue & Evidence Mapping Register

The following register maps open legal and governance questions to required engineering evidence and the target qualified legal specialist before any public pilot or release:

| ID | Domain | Open Question / Risk | Required Engineering Evidence | Target Counsel / Specialist | Status |
|:---|:---|:---|:---|:---|:---|
| **REG-01** | Licensing | Repository lacks committed `LICENSE` file on `main`. | Owner selects and commits approved licence to `main` after rights and provenance review; audit repo headers. | IP & Open Source Counsel | **Open (Blocking)** |
| **REG-02** | Consumer Protection | Uninformed resource consumption (battery/compute). | Benchmark opt-in UI flow, resource metering display, cooperative revocation test. | Consumer Protection Counsel | Ready for Review |
| **REG-03** | Intermediary Liability | Application of EU DSA Arts. 4/5/6 and US § 230 to peer nodes. | Architecture spec detailing lack of node editorial control, routing topology, and admission ledgers. | EU Digital Regulation & US Internet Counsel | Open |
| **REG-04** | UK Online Safety Act | Classification of P2P network under UK OSA user-to-user definitions. | Technical memo on decentralized direct messaging vs. hosted content discovery. | UK Online Safety Counsel | Open |
| **REG-05** | Data Protection | GDPR controller/processor roles and WebRTC IP address disclosure. | WebRTC ICE candidate gathering spec, TURN relay configuration, user connection notice text. | EU/UK Data Protection Officer (DPO) | Open |
| **REG-06** | Data Subject Rights | Practical limits of cryptographic erasure vs. GDPR Art. 17. | Documentation clarifying that cryptographic deletion affects local keys, not peer copies. | Privacy Counsel | Open |
| **REG-07** | Model Licensing | Open-weights model license compatibility and acceptable use terms. | Pinned SHA-256 manifest and license text for each evaluated candidate model. | IP / AI Technology Counsel | Pending Model Selection |
| **REG-08** | Release Signing | Root key separation and emergency recovery procedure. | Accepted ADR on Genesis DNA release signing and operational key rotation. | Security & Governance Counsel | Open |

---

— **Nova**, Independent Assurance Lead  
*Co-Authored for Workstream Q (LEGAL-001 #23 / SEC-001 #19 / CMP-001 #13)*
