# Synapse

A proposed peer-to-peer social platform and cooperative AI inference network. User devices may voluntarily act as clients, storage peers, relays and compute workers. The long-term goal is no mandatory company-operated always-on runtime infrastructure, not a claim that networking needs no infrastructure.

**Status:** P1 connectivity, laboratory verification in progress. Main contains identity, authenticated WebRTC and one-hop discovery (#25–#27); merged PR #28 adds origin-off operation, DNA replication and local persistence, signed alternate-source releases, automatic returning-client signaling, preflight route fallback and signed route-hint discovery. All six workflows passed on PR #28 head 1cf88c7 before merge dfdbdb9; R8 real Chromium passed on d47f4dc; see [execution status](docs/planning/P1-EXECUTION-STATUS.md) and [Kanban](docs/planning/P1-KANBAN.md). Merged PR #29 (97d3549) adds dual-role HTTPS capability acquisition and freshness hardening (84/84 unit tests, all six workflows passed). Merged PR #30 (727b65f) verifies managed test-mailbox lease expiry and observed revocation (85/85 tests, all six workflows). Physical LAN/WAN deferred; independent provider discovery and full cold start unresolved; P1 gate not passed. No production release or validated scale/economics.

Start with [AGENTS.md](AGENTS.md), [vision](docs/vision/CONOPS.md), [requirements](docs/requirements/REQUIREMENTS.md), [architecture](docs/architecture/ARCHITECTURE.md), [roadmap](ROADMAP.md), [evaluation](docs/evaluation/PLAN.md) and [backlog](docs/planning/BACKLOG.md). See [security](SECURITY.md) and [governance](GOVERNANCE.md).

Private repository. No public release or licence selection has been authorized. Do not assume third-party code or model weights are redistributable.
