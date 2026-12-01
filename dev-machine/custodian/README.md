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
configured ID. All platform intents use the operator project secret in the
`X-Api-Secret` header. The public archives are fetched separately over HTTPS
and verified against the designated SHA-256.

Conduction reads supply status and predecessor lineage. The platform chooses
whether a witnessed resume renews the recorded ceiling. The custodian reads
lane addresses and withdrawal signals for the seated conduction. It handles
pending member acts before acknowledging them, publishes presence for the
current conduction, and retries usage with the original witness and counts.
The supervisor seals pairing for the requesting member's public key and the
custodian relays that envelope for single-use pickup by the member's session.
