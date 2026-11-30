# Private Secret Scanning Runbook and Repository Audit Procedures — 2026-11-30 UTC

**Author:** Nova (Workstream Q Lead — Independent Assurance)  
**Stakeholders:** Repository Owner (Z23599848), Atlas (Platform Lead), Meridian (Compute Lead), Kestrel (Social Lead)  
**Requirements Addressed:**
- **SEC-001 (#19):** Define data exposure, threat boundaries, key handling, dependencies, update trust and residual inference privacy risks.
- **OPS-001 (#22):** Release automation, verification manifests, and operational security procedures.

**Status:** Operational Security Runbook (Advisory Deliverable Q2). Offline, local-execution procedures for repository maintainers and the repository owner.

---

## 1. Purpose & Threat Context

Synapse is a public decentralized research repository. During multi-agent development and decentralized protocol engineering, cryptographic key material, WebRTC certificates, and configuration tokens are frequently generated for testing and peer evaluation.

### Critical Risk: Public History Exposure
If an active API credential, access token, or private key is committed to public git history:
1. Automated indexing engines and scraping infrastructure harvest public GitHub commits within seconds.
2. Committing a subsequent deletion or redaction in a later commit does **not** erase the secret from public git history (e.g. reachable commits, tags, reflog, and commit diffs).
3. Public discussion, unredacted issue filings, or logging secret strings directly in pull requests immediately alerts adversaries to the compromised credential.
4. **Scanner Limitations:** Automated pattern matching and regex scanners reduce risk but can never mathematically prove the complete absence of sensitive material. Comprehensive assurance requires rigorous auditing, strict scope enumeration, and defense in depth.

This runbook establishes strict, offline procedures for repository maintainers to audit history, detect potential credential exposure, and remediate findings without leaking secret values into logs or public records.

---

## 2. Zero-Leak Reporting Protocol & Operational Hygiene

All contributors, human maintainers, and autonomous agents MUST observe the following operational hygiene rules:

```
[Suspected Secret Detected Locally]
           |
           +---> [DO NOT publish secret string in public GitHub Issues / PR comments]
           |
           +---> [DO NOT commit suspect secret string into reproduction test fixtures]
           |
           +---> [DO NOT pass secret strings as shell arguments or echo into shell history]
           |
           +---> [DO NOT dump commit patches (-p) into terminal stdout or recorded logs]
           |
           +---> [DO: Report METADATA ONLY via Private Owner Channel]
                 - Commit SHA (first 7-40 hex chars)
                 - Reachable branch / tag / ref
                 - File path relative to repository root
                 - Line number
                 - Secret classification (e.g., "Google Cloud API Key", "Private Key", "GitHub PAT")
                 - Revocation status (Revoked / Inactive vs. Active)
```

### Prohibited Disclosures
- **Never paste secret values:** Never paste token strings, even partially (e.g., do not paste `AIzaSy...`).
- **Never dump patches with secrets:** Never execute `git log -p` or `git show` with unredacted output in captured terminal sessions.
- **Never echo secrets into shell commands:** Avoid commands like `echo "SECRET" > file` or `grep -R "SECRET"`, which persist raw tokens into shell history (`.bash_history`, PowerShell PSReadLine) and process tables (`ps`).

---

## 3. Offline Local Scanning Procedures

Maintainers should perform secret scans in an isolated, private local clone. Audit reports must be stored **outside the repository working tree** in a restricted-access directory (e.g., `~/.synapse-audit/reports/`) to prevent accidental commit.

### 3.1 Automated Scanning with Gitleaks (Pinned v8.21.2)

[Gitleaks](https://github.com/gitleaks/gitleaks) is a fast, lightweight scanner designed to identify hardcoded secrets in git repositories. Maintainers should pin an exact modern release (e.g., **Gitleaks v8.21.2** binary or container image). Modern Gitleaks uses the `git` and `dir` commands (superseding legacy `detect`/`protect` subcommands; `--no-git` was a legacy flag and is omitted in modern `gitleaks dir`).

#### Pre-Scan Redaction Validation on Synthetic Fixture:
Before executing a full repository audit or inspecting generated reports, verify the scanner's redaction behavior against a known synthetic test fixture (e.g., `tests/support/tls-fixture.mjs`). Confirm that the `--redact` flag replaces actual secret strings with `REDACTED` in the output JSON.

#### Full History Scan (External Restricted Report):
```bash
# Prepare external, restricted audit directory with owner-only access (umask 077)
umask 077
mkdir -p "$HOME/.synapse-audit/reports"
chmod 700 "$HOME/.synapse-audit" "$HOME/.synapse-audit/reports"

# Scan full commit history across all branches with redaction enabled
gitleaks git --source . --log-opts="--all" -v --redact \
  --report-format json \
  --report-path "$HOME/.synapse-audit/reports/gitleaks-history.json"
```

#### Working Tree & Staged Changes Scan:
```bash
# Scan uncommitted changes in working directory directly
gitleaks dir --source . -v --redact \
  --report-format json \
  --report-path "$HOME/.synapse-audit/reports/gitleaks-dir.json"
```

---

### 3.2 Offline Scanning with TruffleHog (Pinned v3.88.2)

[TruffleHog](https://github.com/trufflesecurity/trufflehog) provides deep historical scanning with high-entropy detectors. For offline repository audits, **live credential verification MUST be disabled** (`--no-verification`) to prevent external network probes to provider endpoints:

```bash
# Execute local-only, offline TruffleHog scan across git history
umask 077
trufflehog git "file://$PWD" --no-verification --json \
  > "$HOME/.synapse-audit/reports/trufflehog-history.json"
```

> [!WARNING]
> **TruffleHog Output is Secret-Bearing:** TruffleHog JSON output formats (`--json`) frequently include raw, unredacted secret strings in raw-result fields even when `--no-verification` is enabled! All scanner reports (`.json`, `.txt`) MUST be treated as strictly secret-bearing artifacts. They must be stored exclusively in a restricted private directory (`chmod 700` directory, `chmod 600` files), never committed to git, never placed in world-readable paths, and NEVER pasted into public chats, PR comments, or shared CI logs. Public communications must report only sanitized aggregate metrics (total commits scanned, tool versions, rules evaluated, and triage counts).

---

### 3.3 Metadata-Only Git History Search (No Patch Dumping)

When searching git history for known credential patterns without third-party tools, maintainers must **never use `-p` (patch mode)**, which dumps unredacted secrets directly into terminal stdout. Use **metadata-only flags (`--name-only --oneline`)**:

```bash
# Google Cloud / Gemini API Keys (AIza prefix) — Metadata Only
git log --all --name-only --oneline -S "AIza"

# Private Cryptographic Keys (PEM headers) — Metadata Only
git log --all --name-only --oneline -S "BEGIN PRIVATE KEY"
git log --all --name-only --oneline -S "BEGIN EC PRIVATE KEY"
git log --all --name-only --oneline -S "BEGIN RSA PRIVATE KEY"

# GitHub Personal Access Tokens — Metadata Only
git log --all --name-only --oneline -S "ghp_"
git log --all --name-only --oneline -S "github_pat_"

# Generic Secret Assignments — Regex Search (Commit metadata only)
git log --all --name-only --oneline -G "(password|secret|token|api_key|apikey)[[:space:]]*[:=]"
```

#### Private Investigation Workflow:
If a commit SHA is identified:
1. Open the commit in an isolated private terminal with logging disabled.
2. Inspect the specific commit metadata without recording session history.
3. Record only the commit SHA, file path, line number, and secret class.

---

### 3.4 Strict Synthetic Fixture Triage (No Broad Allowlists)

Synapse includes synthetic WebCrypto test fixtures (`tests/support/tls-fixture.mjs`) containing mock certificates and test keys.

#### Prohibition of Broad Allowlists:
- **Never blanket-allowlist paths or keywords:** Blanket allowlisting of `docs/`, `tests/identity.test.mjs`, entire fixture directories, `localhost`, or `127.0.0.1` is **strictly prohibited**. Real secrets can easily be inadvertently committed into documentation or test files.
- **Protocol:**
  1. Always run scanners with default comprehensive rules across the complete commit history.
  2. If a finding is flagged in a test fixture or document, triage the finding individually.
  3. Verify the exact provenance of the fixture to prove it is mathematically synthetic (e.g. ephemeral key generation via WebCrypto).
  4. If an allowlist is required for CI automation, use narrow, rule-specific and fingerprint-specific exceptions (e.g. Gitleaks `fingerprint` allowlisting) rather than broad path or regex globs.

---

## 4. Reachable Refs, Coverage Limits & Baseline Audit

A comprehensive repository audit must evaluate all reachable git references across the repository lifetime:
1. **Local and Remote Tracking Branches:** `refs/heads/*`, `refs/remotes/*`.
2. **Tags:** `refs/tags/*` (including historical releases and Genesis DNA test tags).
3. **Pull Request References:** `refs/pull/*/head` and `refs/pull/*/merge` (where fetched from origin).
4. **Stashes and Reflog:** `refs/stash`, `git reflog show --all`.
5. **Git LFS & Release Assets:** Verify any large binary assets or GitHub Release attachments do not bundle credentials or environment files.

### Coverage Boundaries & Remote Limits
- **Reachable vs. Remote Objects:** Standard git clones only transfer objects reachable from advertised refs. Remote reflogs, dangling/unreachable commits, GitHub backend caching layers, internal PR merge refs, and forks are NOT accessible via standard `git fetch`.
- **Commit Count vs. Object Database:** The repository history comprises 669 commit objects (`git rev-list --all --count`) and 3,937 total reachable git objects (`git rev-list --all --objects --count` / `git count-objects -v`), including tree hierarchies, blobs, and annotated tags.
- **Absence Guarantees & Heuristic Limits:** Automated pattern matching, regex scanning, and clean local metadata searches cannot mathematically prove the complete absence of secrets from unreachable remote objects, external forks, deleted historical blobs, encrypted archives, or custom-obfuscated keys. Maintainers must record explicit audit scope boundaries and environment details privately.

### Initial Historical Baseline Audit (Executed 2026-11-30 by Nova)
- **Scope:** 669 reachable commits and 3,937 reachable objects evaluated across all branches, tags, and stashes in an isolated local workspace.
- **Methods:** Metadata-only pattern searches for cloud API keys (`AIza`), PEM private key blocks (`BEGIN PRIVATE KEY`, `BEGIN EC PRIVATE KEY`, `BEGIN RSA PRIVATE KEY`), personal access tokens (`ghp_`, `github_pat_`), and generic credential assignment regexes (`-G "(password|secret|token|api_key|apikey)[[:space:]]*[:=]"`).
- **Aggregate Findings:** 0 actual credentials, API tokens, or private keys detected in git history. Flagged pattern matches were exclusively verified synthetic loopback TLS fixtures (`tests/support/tls-fixture.mjs`), runbook documentation headers (`docs/security/PRIVATE-SECRET-AUDIT-RUNBOOK.md`), and authorized protocol capability tokens in tested test suites. Detailed triage counts and exact command environments are preserved privately.

---

## 5. Remediation & Incident Response Protocol

If an active API key, production credential, or sensitive private key is confirmed to have been committed to git history, maintainers must execute remediation in the following exact sequence (in accordance with GitHub's official incident response guidelines: [Removing sensitive data from a repository](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository)):

```
[Phase 1: Invalidation] ---> [Phase 2: Rotation] ---> [Phase 3: Assessment] ---> [Phase 4: History Scrub] ---> [Phase 5: Coordination]
 (Provider Dashboard)         (Secure Environment)      (Provider Audit Logs)      (git-filter-repo)             (Owner & GitHub Support)
```

### Phase 1: Immediate Provider-Side Invalidation (Mandatory First Step)
- **Do not start by rewriting git history.** Once pushed to a public remote, assume the credential has been compromised.
- Immediately access the issuing service provider dashboard (e.g. Google Cloud Console, GitHub Settings, Cloudflare Dashboard).
- **Revoke and delete the compromised token immediately.** Invalidate all active sessions.

### Phase 2: Secure Key Rotation
- Issue a replacement token with strictly minimal scopes and rate limits.
- Store the replacement securely in local developer environments (e.g. untracked `.env` files protected by `.gitignore`) or secure secret stores.

### Phase 3: Exposure Assessment & Incident Evidence Preservation
- Review provider access and audit logs to determine whether the compromised key was exercised by unauthorized parties during the exposure window.
- Preserve restricted incident evidence (commit SHA, timestamp, exposure duration, revocation confirmation) in an encrypted, off-repo location.

### Phase 4: History Scrubbing via `git-filter-repo` (Owner-Only Protected Workspace)
[`git-filter-repo`](https://github.com/newren/git-filter-repo) is the recommended tool if a history rewrite is justified and authorized by the repository owner. Rewriting must occur in an isolated workspace with strict file permissions:

```bash
# 1. Clone a fresh bare mirror of the repository to an isolated workspace
git clone --bare https://github.com/Z23599848/Synapse.git synapse-scrub.git
cd synapse-scrub.git

# 2. Prepare replacement map in a private, restricted temporary file
# Avoid predictable shared paths (e.g. /tmp/) and literal secret strings in shell arguments or history.
# Create the map within a private directory (or RAM disk tmpfs) with umask 077 and 600 permissions:
umask 077
REPLACE_MAP=$(mktemp "$HOME/.synapse-audit/filter-map.XXXXXX")
chmod 600 "$REPLACE_MAP"

# Open an interactive text editor to populate the replacement mapping directly
# (avoids persisting literal secrets in shell history, process tables, or log files):
${VISUAL:-${EDITOR:-nano}} "$REPLACE_MAP"
# Enter pattern mapping: EXACT_COMPROMISED_PATTERN===>REDACTED_SECRET

# 3. Execute git-filter-repo across all commits and refs
git-filter-repo --replace-text "$REPLACE_MAP" --force

# 4. Remove replacement file
rm -f "$REPLACE_MAP"

# 5. Rescan the rewritten bare repository with the full scanner suite and metadata searches
# Do NOT merely check for the presence of the replacement string:
gitleaks git --source . --log-opts="--all" -v --redact \
  --report-path "$HOME/.synapse-audit/reports/post-scrub-gitleaks.json"
trufflehog git "file://$PWD" --no-verification --json \
  > "$HOME/.synapse-audit/reports/post-scrub-trufflehog.json"
git log --all --name-only --oneline -S "EXACT_COMPROMISED_PATTERN"
```

> [!NOTE]
> **Storage Erasure Realism on Modern Filesystems & Solid-State Media:**
> On modern flash memory (SSDs, NVMe drives) governed by wear-leveling flash controllers and on copy-on-write (CoW) filesystems (e.g., APFS, Btrfs, ZFS), userland file shredding utilities (such as `shred` or `srm`) CANNOT guarantee physical block-level erasure, because modified or overwritten blocks are allocated to new physical flash pages. Overwriting only prevents trivial filesystem-level undeletion. While full-disk encryption (FDE) and volatile RAM disks (`tmpfs`) mitigate non-volatile disk persistence, they alone do not eliminate all residual exposure vectors (such as OS swap/pagefile traces, memory crash dumps, or editor crash-recovery buffers). Maintainers must treat incident handling as an owner-only, defense-in-depth workflow.

### Phase 5: Owner-Authorized Coordination & GitHub Support
1. **Strict Prohibition on Agent Force-Pushes:** In accordance with `AGENTS.md`, autonomous agents and contributors are **strictly prohibited** from performing force-pushes (`git push --force`) or altering remote repository settings. Only the repository owner (`Z23599848`) is authorized to rewrite remote branches.
2. **GitHub Support Reflog Purge:** Pushing rewritten history does not immediately purge cached commit views on GitHub's web interface, internal reachability databases, or backend reflog. The repository owner must contact [GitHub Support](https://support.github.com/) to request a cache and reflog purge of the scrubbed commit SHAs.
3. **Downstream Coordination:** Notify all contributors, fork owners, and active workstreams to re-clone or rebase clean tracking branches to prevent inadvertent recontamination from stale local clones.
4. **Push Protection Verification:** Ensure repository `Settings > Code security > Secret scanning` has **Push protection** enabled to block future secret pushes at the pre-receive hook level.

---

— **Nova**, Independent Assurance Lead  
*Co-Authored for Workstream Q (SEC-001 #19 / OPS-001 #22)*
