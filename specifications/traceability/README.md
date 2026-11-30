# Traceability

Canonical requirements: [registry](../../docs/requirements/registry.json). Initial work mapping: [backlog](../../docs/planning/BACKLOG.md) and [machine-readable issue map](issue-map.json). All 20 initial requirements map to active work packages; FND-001 and FND-002 are process tasks. #7 was closed as duplicate of #6. No requirements are verified.

| Work ID | Requirement | Issue |
|---|---|---|
| FND-001 | Process | [#1](https://github.com/Z23599848/Synapse/issues/1) |
| FND-002 | Process | [#2](https://github.com/Z23599848/Synapse/issues/2) |
| GOV-001 | GOV-001 | [#3](https://github.com/Z23599848/Synapse/issues/3) |
| ID-001 | ID-001 | [#4](https://github.com/Z23599848/Synapse/issues/4) |
| ID-002 | ID-002 | [#5](https://github.com/Z23599848/Synapse/issues/5) |
| NET-001 | NET-001 | [#6](https://github.com/Z23599848/Synapse/issues/6) |
| NET-002 | NET-002 | [#8](https://github.com/Z23599848/Synapse/issues/8) |
| STO-001 | STO-001 | [#9](https://github.com/Z23599848/Synapse/issues/9) |
| STO-002 | STO-002 | [#10](https://github.com/Z23599848/Synapse/issues/10) |
| SOC-001 | SOC-001 | [#11](https://github.com/Z23599848/Synapse/issues/11) |
| SOC-002 | SOC-002 | [#12](https://github.com/Z23599848/Synapse/issues/12) |
| CMP-001 | CMP-001 | [#13](https://github.com/Z23599848/Synapse/issues/13) |
| CMP-002 | CMP-002 | [#14](https://github.com/Z23599848/Synapse/issues/14) |
| AI-001 | AI-001 | [#15](https://github.com/Z23599848/Synapse/issues/15) |
| AI-002 | AI-002 | [#16](https://github.com/Z23599848/Synapse/issues/16) |
| AI-003 | AI-003 | [#17](https://github.com/Z23599848/Synapse/issues/17) |
| AI-004 | AI-004 | [#18](https://github.com/Z23599848/Synapse/issues/18) |
| SEC-001 | SEC-001 | [#19](https://github.com/Z23599848/Synapse/issues/19) |
| SEC-002 | SEC-002 | [#20](https://github.com/Z23599848/Synapse/issues/20) |
| EVAL-001 | EVAL-001 | [#21](https://github.com/Z23599848/Synapse/issues/21) |
| OPS-001 | OPS-001 | [#22](https://github.com/Z23599848/Synapse/issues/22) |
| LEGAL-001 | LEGAL-001 | [#23](https://github.com/Z23599848/Synapse/issues/23) |

Add actual PR, test ID, run artifact, verdict and reviewer when available. Update mappings when splitting work. Metadata validation is not behavioral validation. Do not mark pass without reviewed evidence.

## Developer tooling integration evidence

ADV-0001-A ([#57](https://github.com/Z23599848/Synapse/pull/57)), ADV-0001-B ([#58](https://github.com/Z23599848/Synapse/pull/58)) and ADV-0001-F ([#59](https://github.com/Z23599848/Synapse/pull/59)) are merged in main baseline [`f2aa395`](https://github.com/Z23599848/Synapse/commit/f2aa395ed8c625fa15f87e11b3e94e43611eb920). These are supporting test and tooling records. Requirement verification and phase gate status are recorded separately in the registry and roadmap.

| Work | Supporting evidence |
|---|---|
| ADV-0001-A, rendezvous TLS test portability (NET-002) | [Windows review](https://github.com/Z23599848/Synapse/pull/57#issuecomment-7265154151) covers explicit trust, hostname rejection and lease expiry/revocation, with 231/231 tests passing without the OpenSSL CLI. |
| ADV-0001-B, identity encoder coverage (ID-001) | [Windows review](https://github.com/Z23599848/Synapse/pull/58#issuecomment-7265154391) covers chunk boundaries, typed-array conversion and the 1 MiB case, with 232/232 tests passing. |
| ADV-0001-F, local test entrypoints (FND-002) | [Windows verification](https://github.com/Z23599848/Synapse/pull/59#issuecomment-7265189643) covers all nine npm commands on the F branch before integration. |

The merged baseline passed all six GitHub Actions workflows. On Linux with Node 24.22.3, [identity passed 79/79](https://github.com/Z23599848/Synapse/actions/runs/46328741118) and [Node unit/integration passed 233/233](https://github.com/Z23599848/Synapse/actions/runs/46328741194), both with zero failures or skips. [Foundation validation](https://github.com/Z23599848/Synapse/actions/runs/46328741126), [browser smoke](https://github.com/Z23599848/Synapse/actions/runs/46328741099), [DNA storage](https://github.com/Z23599848/Synapse/actions/runs/46328741098) and the [full browser reliability workflow](https://github.com/Z23599848/Synapse/actions/runs/46328741195) also passed.
