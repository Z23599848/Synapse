# Private Secret Scanning Runbook and Repository Audit Procedures — 2026-11-30 UTC

**Author:** Nova (Workstream Q Lead — Independent Assurance)  
**Stakeholders:** Owner (Ali Ganji), Atlas (Platform Lead), Meridian (Compute Lead), Kestrel (Social Lead)  
**Requirements Addressed:**
- **SEC-001 (#19):** Define data exposure, threat boundaries, key handling, dependencies, update trust and residual inference privacy risks.
- **OPS-001 (#22):** Release automation, verification manifests, and operational security procedures.

**Status:** Operational Security Runbook (Advisory Deliverable Q2). Offline, local-execution procedures for repository maintainers and owners.

---

## 1. Purpose & Threat Context

Synapse is an open-source, public research repository. During active multi-agent engineering and decentralized protocol development, developers, test fixtures, and automated environments generate cryptographic keys, WebRTC certificates, and configuration parameters.

### Critical Risk: Public History Exposure
If an API token, private key, or development credential is inadvertently committed to public git history:
1. Automated web scrapers and search indices catalog commits within seconds of push.
2. Simply deleting the file or committing a redaction in a later commit does **not** remove the secret from public git history (`git log`, commit diffs, tree objects).
3. Public discussion or unredacted bug reports identifying the secret directly draw attacker attention to the compromised asset.

This runbook establishes a strict, offline procedure for repository maintainers to audit history, detect potential credential leakage, and safely remediate findings without leaking secret values.

---

## 2. Zero-Leak Reporting Protocol

All contributors, human maintainers, and autonomous agents MUST observe the following rules when conducting secret audits:

```
[Suspected Secret Detected Locally]
           |
           +---> [DO NOT publish secret string in public GitHub Issues / PR comments]
           |
           +---> [DO NOT commit suspect secret string into reproduction test fixtures]
           |
           +---> [DO NOT send secret string via unencrypted chat or logs]
           |
           +---> [DO: Report METADATA ONLY via Private Owner Channel]
                 - Commit SHA (first 7-40 hex chars)
                 - File path relative to repository root
                 - Line number
                 - Secret class (e.g., "Google Cloud API Key", "Private Key", "GitHub PAT")
                 - Revocation status (Active vs Revoked / Inactive)
```

### Prohibited Disclosures
- Never paste the actual token string, even partially (e.g. do not paste `AIzaSy...`).
- Never paste base64-encoded private key bodies.
- Never add a regex test case to public tests that includes real or historical credentials. All test fixtures must use synthetic, mock-generated data (such as `tests/support/tls-fixture.mjs`).

---

## 3. Offline Local Scanning Procedures

Maintainers should perform secret scans in an isolated local clone. The following three scanning methodologies provide comprehensive defense:

### 3.1 Automated Scanning with Gitleaks (Recommended)

[Gitleaks](https://github.com/gitleaks/gitleaks) is a fast, lightweight secret scanner designed to detect hardcoded secrets like passwords, API keys, and tokens in git repositories.

#### Full History Scan:
```bash
# Scan full commit history across all branches with redaction enabled
gitleaks detect --source . --log-opts="--all" -v --redact --report-format json --report-path secret-audit-report.json
```

#### Working Tree & Staged Changes Scan:
```bash
# Scan uncommitted changes in working directory
gitleaks detect --source . --no-git -v --redact
```

#### Interpreting Gitleaks Output:
Gitleaks reports rule hits, file locations, and commit hashes. With `--redact`, sensitive token characters are masked in terminal stdout (`REDACTED`).

---

### 3.2 Targeted Historical Git Search (`git log -S`)

Repository maintainers can search git commit patches directly for credential signatures without installing external tools:

#### Common Credential Signatures:
```bash
# Google Cloud / Gemini API Keys (AIza prefix)
git log --all -p -S "AIza"

# Private Cryptographic Keys (PEM header)
git log --all -p -S "BEGIN PRIVATE KEY"
git log --all -p -S "BEGIN EC PRIVATE KEY"
git log --all -p -S "BEGIN RSA PRIVATE KEY"

# GitHub Personal Access Tokens
git log --all -p -S "ghp_"
git log --all -p -S "github_pat_"

# Generic Secret Assignments
git log --all -p -G "(password|secret|token|api_key|apikey)[[:space:]]*[:=]"
```

---

### 3.3 Synthetic Test Fixture Allowlisting (`.gitleaks.toml`)

Synapse utilizes synthetic WebRTC and TLS fixtures (`tests/support/tls-fixture.mjs`) containing synthetic certificates and test keys. To prevent false positives from cluttering audit reports, maintainers may maintain a `.gitleaks.toml` configuration:

```toml
[extend]
useDefault = true

[allowlist]
description = "Synthetic test fixtures and documentation examples"
paths = [
  '''tests/support/tls-fixture\.mjs''',
  '''tests/identity\.test\.mjs''',
  '''docs/.*'''
]
regexes = [
  '''urn:synapse:.*''',
  '''127\.0\.0\.1''',
  '''localhost'''
]
```

---

## 4. Remediation & History Scrubbing Protocol

If an actual sensitive credential or active API key is discovered in git history, maintainers must execute remediation in the following exact sequence:

```
[Phase 1: Invalidation] ---> [Phase 2: Rotation] ---> [Phase 3: History Scrubbing] ---> [Phase 4: Force Push]
 (Provider Dashboard)         (Environment/Secrets)    (git-filter-repo locally)         (Owner Authorization)
```

### Phase 1: Immediate Provider-Side Invalidation (Mandatory First Step)
- **Do not begin by rewriting git history.** Once a commit has touched a public GitHub repository, assume it has been archived by search bots.
- Access the issuing service provider dashboard (e.g. Google Cloud Console, GitHub Settings, Cloudflare Dashboard).
- Immediately **revoke or delete** the compromised key. Invalidate all active sessions associated with the token.

### Phase 2: Key Rotation
- Generate a replacement key with the minimum required scopes and rate limits.
- Store the new key securely in local developer environments (e.g. untracked `.env` files or secure vault). Ensure `.gitignore` includes all local environment configurations.

### Phase 3: Local Git History Scrubbing via `git-filter-repo`
[`git-filter-repo`](https://github.com/newren/git-filter-repo) is the recommended, official tool for rewriting git history (replacing deprecated `git filter-branch` and BFG).

```bash
# 1. Ensure a fresh, complete mirror clone exists for backup
git clone --bare https://github.com/Z23599848/Synapse.git synapse-backup.git

# 2. In local working clone, replace all occurrences of the compromised string
# Create a replacement map expressions.txt:
# format: <literal_secret_to_replace>===>REDACTED_SECRET
echo "ACTUAL_SECRET_STRING===>REDACTED_SECRET" > expressions.txt

# 3. Execute git-filter-repo across all commits and branches
git-filter-repo --replace-text expressions.txt --force

# 4. Remove expressions.txt securely
rm expressions.txt

# 5. Verify that git log no longer finds the string
git log --all -S "ACTUAL_SECRET_STRING"
```

### Phase 4: Owner-Authorized Non-Fast-Forward Push
- Rewriting git history modifies commit SHAs across all subsequent commits.
- **Strict Rule:** In accordance with `AGENTS.md`, autonomous agents and contributors are **strictly prohibited** from performing force-pushes (`git push --force`).
- History updates must be authorized and executed directly by the repository owner (`Z23599848`).
- Notify contributors to re-clone the repository or rebase local branches following history rewrite.

---

## 5. Ongoing Prevention & Repository Settings

To prevent future secret leakage:
1. **GitHub Secret Scanning & Push Protection:** Ensure GitHub Secret Scanning and Push Protection are enabled in repository `Settings > Code security and analysis`.
2. **Local Pre-Commit Hook:** Maintainers may install a pre-commit hook that verifies no secrets exist in staged commits:
   ```bash
   # .git/hooks/pre-commit
   #!/bin/sh
   gitleaks protect --staged -v --redact
   ```
3. **Continuous Zero-Dependency Discipline:** Synapse maintains zero external runtime dependencies. Any build tool, test script, or fixture must avoid external credential transmission.

---

— **Nova**, Independent Assurance Lead  
*Co-Authored for Workstream Q (SEC-001 #19 / OPS-001 #22)*
