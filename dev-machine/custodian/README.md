# Development machine custodian

Set these variables to use the platform adapters. Each process reads one
organization and offering.

| Variable | Value |
| --- | --- |
| `CUSTODIAN_PLATFORM_URL` | Platform HTTPS origin, with no path |
| `CUSTODIAN_PLATFORM_API_SECRET` | Designated operator service project's secret |
| `CUSTODIAN_ORGANIZATION_ID` | Customer organization ID |
| `CUSTODIAN_OFFERING_COMPONENT` | Machine offering component name |
| `CUSTODIAN_ANCHOR_PROJECT` | Project name expected in the entitlement's resolved anchor |
| `CUSTODIAN_ANCHOR_PROJECT_ID` | ID of that anchor project |
| `CUSTODIAN_COMPOSITION_PACKAGE` | Published designation package in the `composition-package-` namespace |
| `CUSTODIAN_WITNESS_HORIZON_SECONDS` | Positive testimony freshness limit |
| `BROKER_ADMIN_URL` | Broker administration origin |
| `BROKER_ADMIN_TOKEN` | Broker administration credential |
| `CUSTODIAN_STATE_DIR` | Directory for durable convergence state |

The entitlement intent resolves the anchor but omits its project ID. The
custodian checks the configured name against that anchor before using the
configured ID. All platform intents use the operator project secret in the `X-Api-Secret` header.
The public archives are fetched separately over HTTPS and verified against
the designated SHA-256.

QA conduction read projects status and predecessor lineage. It omits the
pinned composition, active horizon, and lane address. The platform
chooses whether a witnessed resume renews the recorded ceiling. The current QA intents
also lack an operator read for withdrawal signals, a member-act relay,
a presence write, a session pairing delivery, and a cognition usage
attestation. The adapters surface named refusals at those boundaries.
The member-act refusal currently prevents a configured custodian from
completing its first convergence tick.
