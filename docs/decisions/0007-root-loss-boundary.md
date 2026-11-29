# ADR-0007 — proposed root-loss and recovery boundary
Status: proposed for owner review. ID-002 #5 / SEC-001 #19. No production approval; no runtime changes in this increment.
## Context
The account/root fingerprint represents a specific public key, not a name. A surviving independent root can authorize a new device and withdraw an old one, with proof of possession and local atomic observation (#53). Nonextractable keys protect against ordinary export, not all local compromise, storage deletion or physical loss. If all trusted root/recovery authority is gone, the current protocol has no cryptographic basis for continuity.
## Alternatives
1. Preserve existing nonextractable root and explicit local recovery boundary: lowest new custody complexity; user must retain independently available root or lose continuity.
2. Encrypted recovery export: requires changing extractability or key generation/custody, secure KDF and AEAD design, password-loss and offline guessing analysis, backup UX and independent review. Not implemented.
3. Threshold trustees / preauthorized recovery keys: could support new recovery mechanisms but changes trust, collusion, availability, revocation and governance assumptions. Not implemented.
## Proposed laboratory policy
Keep option 1 for the current prototype. Do not silently replace a missing root or claim a new fingerprint equals the old one. Without surviving authority, explicitly report unavailable continuity; a new identity may be independently established with fresh trust and consent, not restored ownership. Do not export secrets, transmit keys in DNA, infer trust from names, or introduce automatic account recovery. A compromised root is distinct from a lost device and requires a separate trust-reset or reviewed recovery policy. Social-data recovery is a later P2 design; identity replacement does not restore messages.
## Acceptance and residuals
Existing #41/#42/#43/#53 tests cover nonextractability, local persistence, possession, withdrawal and replacement. They do not verify root-loss recovery, cross-device migration or hardware custody. Owner review and independent crypto/privacy review remain necessary before product defaults. Physical test runbook retained. No requirement or gate marked accepted by this ADR.
