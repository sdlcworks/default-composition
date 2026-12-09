import { parseEnvelope } from "../../../../ade-compositions/t3-code/supervisor/protocol.ts";
import { PortRefusal } from "../ports.ts";
import type { PlatformPorts } from "./unwired.ts";
import { PlatformHttp, textField, timestamp, z } from "./platform-http.ts";
import type { OfferingScope } from "./platform-readback.ts";

const actsSchema = z.object({
  acts: z.array(z.object({
    actId: textField,
    kind: z.enum(["arrival", "start", "upgrade", "retire", "pairing"]),
    principalId: textField,
    organizationId: textField,
    projectId: textField,
    sessionRef: textField,
    at: timestamp,
    machineReservation: textField,
    recipientPublicKey: textField.optional(),
  })),
});
const outcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("served") }),
  z.object({ kind: z.literal("refused"), name: textField }),
]);
const runAddressSchema = z.object({
  address: z.object({ bucket: textField, runPrefix: textField }).nullable(),
});
const withdrawalSchema = z.object({
  conductions: z.array(z.object({
    conduction_id: textField,
    machine_reservation: textField,
    principal_id: textField,
    retire_signals: z.array(z.object({
      specification: textField,
      provider: textField,
      withdrawnRevision: textField,
    })),
  })),
});
const presenceSchema = z.object({
  conductionId: textField,
  machineName: textField,
  machineKey: textField,
  standing: z.enum(["summoning", "ready", "running", "resting", "waking", "retiring", "retired"]),
  brokerAddress: z.string(),
  pairingStanding: z.enum(["none", "pending", "minted"]),
  wakingProgress: z.enum(["provisioning", "booting", "upgrading", "ready"]).nullable(),
});
const pairingReceiptSchema = z.strictObject({});
const codeHostFacetSchema = z.strictObject({ sealed: z.unknown(), expiresAt: timestamp });
const CODE_HOST_FACET_ROUTE = "/code-host-facet";
const usageReceiptSchema = z.object({ fact_id: textField });

export function platformOffering(http: PlatformHttp, scope: OfferingScope): Pick<PlatformPorts,
  "acts" | "runAddresses" | "custody" | "presence" | "pairing" | "usage" | "codeHost"> {
  const path = "/organizations/" + encodeURIComponent(scope.organizationId) +
    "/dev-environment/offerings/" + encodeURIComponent(scope.componentName);

  return {
    acts: {
      async pending() {
        const { acts } = await http.intent(path + "/member-acts/pending", actsSchema);
        if (acts.some(act => act.organizationId !== scope.organizationId)) {
          throw new PortRefusal("member-act-scope-invalid");
        }
        return acts;
      },
      async acknowledge(actId, outcome) {
        const body = outcome.kind === "refused" && outcome.name.startsWith("policy-incomplete:")
          ? { ...outcome, name: outcome.name.replace(":", "-") }
          : outcome;
        await http.intent(path + "/member-acts/" + encodeURIComponent(actId) + "/acknowledge", outcomeSchema, body);
      },
    },
    runAddresses: {
      async laneAddress(taskId) {
        const { address } = await http.intent(
          path + "/conductions/" + encodeURIComponent(taskId) + "/run-address", runAddressSchema,
        );
        return address;
      },
    },
    codeHost: {
      async fetch({ conductionId, ...request }) {
        const { sealed, expiresAt } = await http.intent(
          path + "/conductions/" + encodeURIComponent(conductionId) + CODE_HOST_FACET_ROUTE, codeHostFacetSchema, request,
        );
        try {
          return { sealed: parseEnvelope(sealed, request.commandId), expiresAt };
        } catch {
          throw new PortRefusal("platform-response-invalid");
        }
      },
    },
    custody: {
      async retireSignals(identity, taskId) {
        const { conductions } = await http.intent(path + "/custody-withdrawal", withdrawalSchema);
        const reservation = identity.machineReservation ?? ["machine", identity.organizationId, identity.principalId].join(":");
        const standing = conductions.find(conduction => conduction.conduction_id === taskId);
        if (!standing) return [];
        if (identity.organizationId !== scope.organizationId || standing.principal_id !== identity.principalId ||
            standing.machine_reservation !== reservation) {
          throw new PortRefusal("conduction-coordinate-mismatch");
        }
        return standing.retire_signals;
      },
    },
    presence: {
      async publish(presence) {
        await http.intent(path + "/presence", presenceSchema, presence);
      },
    },
    pairing: {
      async deliver(delivery) {
        await http.intent(path + "/pairing/deliver", pairingReceiptSchema, delivery);
      },
    },
    usage: {
      async attest(fact) {
        await http.intent(path + "/cognition-usage/attest", usageReceiptSchema, fact);
      },
    },
  };
}
