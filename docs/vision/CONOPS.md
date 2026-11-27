# Concept of operations v0.1 (proposed)

## Mission
Build a free, advertisement-free social platform whose consenting participants supply networking, storage and optional compute capacity. A user may initiate an AI request; participating devices execute bounded pieces of model inference and return results. A per-request coordinator can run on the requester's device, not a fixed central service. Long-term: no mandatory company-operated data center or persistent runtime server. A name resolver may be decentralized; an owner-operated resolver is an alternative to evaluate, not an approved dependency.

## Scenarios
- New user installs/opens the application, creates local keys and finds peers via a documented bootstrap method; username is a signed name record, not proof of unique global identity.
- User posts or messages; recipients authenticate and decrypt; offline delivery uses consented encrypted replication, with explicit expiry and deletion limits.
- User opts into compute, selects battery/network/time limits, sees active work and can stop instantly. Worker advertises measured capabilities and accepts bounded model jobs. No inference job uses social data by default.
- Requester selects peers, pins a model manifest, negotiates work, collects results, samples tokens and handles loss or invalid output; failure must be visible.
- Peers disconnect, rejoin or lose storage; system degrades, retries within budget, or explicitly reports unavailability.

## Boundaries
Browser-first experiment (WebGPU/WebRTC candidates), not a commitment to native apps or browser-only production. Dating-specific features, public launch, payment, training, global scale and production SLA are outside MVP. No claim of zero maintenance, zero relay costs or perfect anonymity. Stakeholders: users, volunteer workers, maintainers, abuse-report recipients and model licensors. Success is measured by utility, safety, correctness and economics, not node count alone.

## Genesis and network lineage (owner-directed concept)
The first participant is Genesis; the second is Eve. Both can consume and, with consent, serve verified network artifacts; subsequent participants replicate the network DNA from reachable holders. Genesis is not required to stay online after replication. RTT rather than GPS determines candidate CDN neighborhoods. Survival and newcomer onboarding remain conditional on retained artifacts and reachable bootstrap; see ADR-0005.
