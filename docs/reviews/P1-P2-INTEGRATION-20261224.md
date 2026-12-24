# P1/P2 integration candidate — 2026-12-24

Refs #126. Laboratory integration only; P1 acceptance and P2 product approval remain open. No deployment, real user data, new network services, or gate closure.

## Pinned inputs

Main: aa4bbce4383c5c4146cf65596348ed61a18cdd54

| Existing PR | Source head |
| --- | --- |
| #132 | b443b64491bb574666f7107749a92b225255b3fa |
| #134 | fcad5f78b3d6936f4c3aa54b0222d822cb914778 |
| #135 | 2f58295a221c5df461252cc9ab7156f72586fc94 |
| #92 | 3fd6a21756e9b64bcc298d0d951d2ffb50e3aabe |
| #94 | 2ff259e9cf19a0470fea341d44330d45af0ac29a |
| #102 | 7934fd9cee319ca9178221dbb07d556c1d57310c |
| #103 | 2745102113c4dc1ad378e0e09d8165a5d77af24e |
| #106 | 7a6ffbc305cb1a2295e372c59c724f166a4703ad |

PR #103 is incorporated through its descendant #106. PR #92 is reconciled before #94, preserving the three newer parent commits. No source conflicts occurred in the seven merges.

## Integration changes

- Combine the existing P1 corrections, consensus/PeerLab leases, social E2EE/mailbox and isolated profile-store/profile-exchange research.
- Retain distinct research and product modules; no assumption that overlapping stores are interchangeable.
- Add social tests to the default unit suite. Allow both research workflows to run on PRs targeting main. Retain previous branch filters and existing tests.
- Add a combined unit workflow for the integration candidate.

## Local verification

Tested source snapshot: 4e881f43d74099e583c3d7cadf501d875a9cb604.
Node.js 22.15.1 (official archive SHA-256 verified); Ubuntu laptop; non-root bubblewrap sandbox, read-only source, separate network namespace, cleared environment, loopback test fixtures only.

- Foundation validator: 20 requirements, 22 work items and four negative checks passed.
- Combined unit/integration suite: 274 passed, zero failed, skipped or cancelled (18 test files).
- Initial sandbox invocation failed before running tests because /bin/sh was not mounted; corrected launcher subsequently passed.
- Local isolated Chromium harness: first Paxos WebRTC smoke test stopped with CDP timeout (Runtime.evaluate); subsequent browser suites were not reached. Root cause is unconfirmed; do not count this run as a pass. Exact-head GitHub Actions remain pending. Historical single-host browser results do not establish physical WAN interoperability.

## Next integration slice

Review exact combined CI, reconcile duplicate ADR numbering against PR #54, then review P3 dependency chains and consent boundaries. Maintain synthetic/opt-in lab scope; no automatic adoption of runtime or release policies.
