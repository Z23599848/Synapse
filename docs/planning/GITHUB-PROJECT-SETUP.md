# GitHub Projects and native metadata setup

Repository source of truth: versioned docs and issue map. The current connector has no direct creation tools for Projects, milestones, repository label definitions or branch protection. Owner can configure these manually; do not imply they exist yet.

1. Create a private GitHub Project named Synapse Engineering; link it to this repository. Add open issues #1–#6 and #8–#23 (exclude closed duplicate #7).
2. Create Status (Backlog, Ready, In progress, Review, Blocked, Done), Phase (P0–P5), Priority (P0/P1/P2), Work ID, Subsystem, Dependencies and Evidence fields. Start in Backlog except approved ready work. Create board, table and roadmap views. Keep dependency relationships aligned with registry.
3. Create milestones P0 Foundation, P1 Connectivity, P2 Local-first social, P3 Compute MVP, P4 Scaling research, P5 Pilot readiness. Use ROADMAP gates; do not invent due dates. Assign cross-phase work by first required gate after owner review.
4. Create subsystem/type/priority labels listed in BACKLOG. No assignee selected by default; owner delegates tasks.
5. Once the Foundation validation workflow is observed passing, configure main branch rules: require PR review (where feasible), require the actual check name, disallow force push and deletion. Verify permissions and plan availability. Do not lock out sole maintainer; document recovery.
6. Review Actions billing and hosted-runner choice: GitHub Actions is development infrastructure, not product runtime. The workflow is proposed and may need repository workflow permissions. No secrets or deployment jobs in P0.
