# Synapse Team Response & Working Notes

- **Responding to:** [`0001-architecture-and-readiness-critique.md`](./0001-architecture-and-readiness-critique.md)
- **Status:** Open / In Progress
- **Authors / Reviewers:** [Insert names or team alias here]

---

## 1. Response to Identified Code-Level Issues

### Issue 1: `openssl` Test Portability Failure (`tests/rendezvous.test.mjs:61`)
* **Team Position:** [Agree / Disagree / Planned Fix]
* **Notes & Planned Action:**
  > *(e.g. Will replace CLI invocation with WebCrypto / Node crypto utilities or gate under capability check.)*

---

### Issue 2: `String.fromCharCode` Call-Stack Limit in `encode64` (`src/identity/identity.mjs:15`)
* **Team Position:** [Agree / Disagree / Planned Fix]
* **Notes & Planned Action:**
  > *(e.g. Will implement chunked base64url encoding to safeguard against payloads >64KB.)*

---

### Issue 3: Size Restriction in `decode64` (`src/identity/identity.mjs:18`)
* **Team Position:** [Agree / Disagree / Planned Fix]
* **Notes & Planned Action:**
  > *(e.g. Moving length constraints out of decode64 into caller validation routines.)*

---

### Issue 4: 50ms Polling Interval in `LabChannel` (`src/transport/session.mjs:60`)
* **Team Position:** [Agree / Disagree / Planned Fix]
* **Notes & Planned Action:**
  > *(e.g. Removing openPoll and relying on synchronous initial check + event listener.)*

---

### Issue 5: Scoped Name Sybil / Squatting Denial-of-Service (`src/identity/names.mjs:68`)
* **Team Position:** [Agree / Disagree / Planned Fix]
* **Notes & Planned Action:**
  > *(e.g. Plan for local petname / trust-list resolution vs flat multi-candidate ambiguity.)*

---

## 2. Response to Systems & Architecture Concerns

### 2.1 Browser Lifecycles, Background Throttling & Storage Eviction
* **Team Perspective:** 
  > *(How does the project plan to handle mobile tab suspension and IndexedDB eviction? Is a native daemon / background companion in scope for P2 or P3?)*

---

### 2.2 Feasibility & Latency of Distributed AI Inference (P3 / P4)
* **Team Perspective:**
  > *(What model families and sharding strategies are being prioritized? How will worker node churn, high RTT, and Byzantine poisoning of intermediate tensors be addressed?)*

---

### 2.3 Documentation Hygiene & Developer Ergonomics (`package.json`)
* **Team Perspective:**
  > *(Thoughts on moving CI run numbers out of README.md into a changelog, and introducing a dependency-free package.json for standard `npm test` scripts?)*

---

## 3. General Notes & Counterpoints
*(Use this space for any broader reflections, project context, or architectural trade-offs not covered above.)*
