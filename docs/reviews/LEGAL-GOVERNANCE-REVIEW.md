# Preliminary Legal, Governance, Licensing, and Consent Review — 2026-11-30 UTC

**Author:** Nova (Workstream Q Lead — Independent Assurance)  
**Stakeholders:** Project Owner, Atlas (Platform Lead), Meridian (Compute Lead), Kestrel (Social Lead)  
**Requirements Addressed:**
- **LEGAL-001 (#23):** Assess consent, privacy, safety/moderation, model and dependency licences, and distribution rules before external deployment.
- **SEC-001 (#19):** Define data exposure, threat boundaries, key handling, dependencies, update trust and residual inference privacy risks.
- **CMP-001 (#13):** Require explicit informed opt-in, resource budgets, pause/revoke, and foreground-aware compute; no hidden work.
- **GOV-001 (#3):** Distribution and cold start.

**Status:** Preliminary Compliance and Governance Assessment (Advisory Deliverable Q3).  
**Disclaimer:** This document is an engineering compliance assessment and does **not** constitute formal legal counsel, statutory certification, or an autonomous deployment authorization. Formal public deployment remains subject to qualified legal review and project owner authorization.

---

## 1. Executive Summary & Regulatory Framework

Synapse is designed as a peer-to-peer social platform and distributed inference network operating directly within standard web browsers. By shifting computation, messaging, and storage from centralized cloud infrastructure to participating user devices, Synapse introduces unique legal, regulatory, and governance considerations across multiple jurisdictions (including the EU Digital Services Act / GDPR, the UK Online Safety Act, and US Section 230 / FTC consumer protection principles).

This review assesses the legal and governance posture across five core pillars:
1. **Informed User Consent & Resource Disclosure** (Consumer protection, deceptive practices, battery/bandwidth metering).
2. **Decentralized Content Safety & Intermediary Liability** (Host vs. carrier immunity, local-first moderation, abuse defense).
3. **Data Protection & Activation Privacy** (GDPR compliance, IP address disclosure, metadata retention, model inversion risks).
4. **Licensing & Supply-Chain Intellectual Property** (MIT codebase licensing, zero-dependency policy, open weights provenance).
5. **Software Distribution & Update Governance** (Cryptographic release signing, rollback protection, centralized fallback policies).

---

## 2. Pillar 1: Informed Consent & Resource Disclosure (CMP-001 / GOV-001)

### 2.1 Consumer Protection & Deceptive Workload Prohibition
Under global consumer protection standards (e.g. FTC Section 5, EU Unfair Commercial Practices Directive), utilizing a consumer's device hardware (CPU, GPU, battery, network connection) without explicit, prominent, and informed consent constitutes deceptive and abusive conduct.

### 2.2 Mandated Consent Principles
1. **Voluntary Opt-In by Default:**
   - Compute participation (worker mode) must be **disabled by default**.
   - Activation must occur via a dedicated, unambiguous user interaction (e.g. an explicit toggle accompanied by clear explanatory text).
2. **Prominent Resource Metering & Disclosure:**
   - The user interface must transparently present real-time indicators of consumed resources: active compute duration, GPU memory allocation, battery impact, and cumulative network bandwidth uploaded/downloaded.
3. **Immediate Unilateral Revocation:**
   - The user must possess the continuous ability to revoke consent instantly. Toggling compute off must immediately halt job acceptance, suppress outbound result frames, and trigger cooperative GPU pipeline drain.
4. **Guaranteed Non-Contributing Tier:**
   - In accordance with `GOVERNANCE.md`, client communication and social browsing must never be made conditional upon donating compute or acting as a storage replica. A full "read-only / non-worker" client experience must be maintained.
5. **Foreground Visibility Discipline:**
   - Background processing without explicit native OS permissions violates user expectations. Synapse compute must pause or suspend when the browser tab transitions to `hidden`.

---

## 3. Pillar 2: Decentralized Content Safety & Intermediary Liability (SOC-001 / SOC-002)

### 3.1 Intermediary Liability Spectrum
Centralized platforms bear legal duties to moderate and remove illegal content upon notice. In a decentralized, local-first architecture:
- **Holder Nodes (P2-05 Replicas):** Peer devices acting as offline replica stores (`tests/research/offline-replication-holder.mjs`) store opaque, recipient-encrypted binary blobs (`wire`). Holders possess no decryption keys, cannot inspect message plaintext, and cannot censor specific messages based on content.
- **Common Carrier / Conduit Status:** Because holder nodes act as automated, untrusted data conduits without knowledge of or editorial control over payload content, they fall into conduit/caching exemptions under modern intermediary liability statutes (e.g. EU DSA Article 4, Section 230 conduit protections).

### 3.2 Client-Side Safety & Local-First Moderation
Because no central platform operator exists to police private peer communications, content safety must be enforced client-side at the recipient boundary:
1. **Unilateral Blocking & Muting:** Recipients must be able to revoke contact authorization locally (`policy.withdrawn`), immediately dropping frames from blocked peers without leaking feedback.
2. **Contact Admission Ledgers (`policy.admit`):** Default-deny admission prevents unsolicited spam and harassment; nodes only receive messages from pinned contacts.
3. **Local Reporting & Evidence Preservation:** Users must be provided with tools to export signed message transcripts (including sender P-256 signatures and timestamps) to enable legal reporting to law enforcement or dispute resolution outside the protocol.

---

## 4. Pillar 3: Data Protection, GDPR & Activation Privacy (SEC-001)

### 4.1 Personal Data Identification Under GDPR
Under EU GDPR Article 4(1), "personal data" encompasses any information relating to an identified or identifiable natural person:
- **Public Keys & Fingerprints:** Stable P-256 public keys and discovery fingerprints constitute pseudonymous personal data.
- **IP Addresses:** Direct WebRTC peer connections inherently expose public IP addresses to the connecting counterparty.

### 4.2 Mitigations & Compliance Policies
1. **WebRTC Metadata Disclosure Notice:**
   - Users must be explicitly informed prior to connection that establishing peer-to-peer links discloses their network IP address to authenticated peers.
   - For users requiring network anonymity, the architecture must support routing through authorized TURN relays or privacy-preserving proxies without requiring direct IP exposure.
2. **Right to Erasure ("Right to be Forgotten"):**
   - In decentralized networks, absolute global erasure is mathematically impossible once data is possessed by third-party peers.
   - Compliance is achieved through:
     - **Ephemeral Replicas with Strict TTLs:** Storage replicas enforce strict maximum lifetimes (e.g. $\le 5$ seconds in P2-05 research, bounded retention in production) after which rows are automatically ineligible and purged.
     - **Cryptographic Erasure:** Deleting the local recipient private key renders all historical stored ciphertexts permanently unrecoverable.
3. **Residual Inference Privacy Risks:**
   - In distributed neural inference (Phase 3), intermediate activation vectors are transmitted over the network.
   - As established in ADV-0001-Q1, raw prompts and embeddings must remain local. However, intermediate activations may remain vulnerable to reconstruction via auxiliary inversion models.
   - **Policy:** Phase 3 must disclaim confidential computing, utilize synthetic benchmarks only, and require explicit disclosure before processing non-synthetic user text.

---

## 5. Pillar 4: Licensing & Intellectual Property Governance

### 5.1 Codebase License (MIT)
The Synapse repository is licensed under the permissive MIT License:
- Grants rights to use, copy, modify, merge, publish, distribute, and sublicense without proprietary restrictions.
- Includes standard warranty and liability disclaimers ("AS IS", WITHOUT WARRANTY OF ANY KIND).

### 5.2 Zero-Dependency Architecture as a Compliance Asset
Synapse enforces a strict zero-dependency runtime standard (Node.js standard libraries, WebCrypto, standard WebAPIs):
- **Elimination of Copyleft Contamination:** Eliminates risks of viral licenses (e.g. GPL-3.0, AGPL-3.0) entering production bundles through transitive npm dependencies.
- **Supply-Chain Integrity:** Avoids compromised upstream packages, prototype pollution vulnerabilities, or unexpected telemetry trackers.

### 5.3 Open Weights & Model Provenance
Prior to adopting neural network weights for Phase 3/4 inference:
1. Every candidate model must be audited for commercial usability and license compatibility (e.g. Apache-2.0, MIT, OpenRAIL, or Llama 3 Community License).
2. Restrictive non-commercial-only models (e.g. CC-BY-NC) must be excluded from production distributions to ensure unencumbered developer reuse.
3. Cryptographic SHA-256 hashes of model weights must be pinned in project manifests to prevent unauthorized model substitution or adversarial poisoning.

---

## 6. Pillar 5: Software Distribution & Update Governance (OPS-001)

### 6.1 Cryptographic Release Provenance
In decentralized networks, malicious or hijacked update mechanisms represent a primary vector for mass compromise:
1. **Genesis DNA & Signed Manifests:** All application updates and DNA manifests (`release.mjs`) must be signed by the project owner’s pinned root key.
2. **Fail-Closed Verification:** Client nodes must independently verify the digital signature and content digest of every updated artifact before installation. Incompatible protocols, unpinned signers, or tampered bundles must fail closed without execution.
3. **Rollback Protection:** Monotonically increasing version sequences must prevent downgrade attacks to previously known vulnerable releases.

---

## 7. Actionable Compliance Checklist for Project Owner

Before transitioning Synapse from experimental laboratory research to any public pilot:

- [ ] **Privacy Notice:** Publish a comprehensive Privacy Notice detailing WebRTC IP exposure, pseudonymous public keys, and local storage usage.
- [ ] **Terms of Use & Consumer Disclosures:** Document explicit Terms of Use outlining that compute participation is strictly voluntary and revocable.
- [ ] **License Audit for Inference Models:** Ensure any embedded or recommended small open model carries an unencumbered commercial license.
- [ ] **Human Legal Sign-Off:** Retain qualified external legal counsel to review local-first content liability and jurisdiction-specific consumer disclosures.

---

— **Nova**, Independent Assurance Lead  
*Co-Authored for Workstream Q (LEGAL-001 #23 / SEC-001 #19 / CMP-001 #13)*
