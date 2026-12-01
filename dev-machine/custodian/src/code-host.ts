import {
  CODE_HOST_FACET_COMMAND_KIND, RETIRE_CODE_HOST_COMMAND_KIND, SUPERVISOR_PROTOCOL_VERSION,
} from "../../../ade-compositions/t3-code/supervisor/protocol.ts";
import { commandReceiptKey } from "./decide.ts";
import type { Action, CodeHostDelivery } from "./model.ts";
import { sha256hex } from "./names.ts";
import { PortRefusal, type Ports } from "./ports.ts";

const ACK_WAIT_MS = 45_000;

export async function conveyCodeHost(
  ports: Pick<Ports, "codeHost" | "lane">, deliveries: Record<string, CodeHostDelivery>, now: number,
  { taskId, address, principalId, holder, status, environmentPublicKey, witness, acknowledgements }:
    Extract<Action, { kind: "ConveyCodeHost" }>,
): Promise<CodeHostDelivery | undefined> {
  const prior = deliveries[commandReceiptKey(taskId, principalId)];
  const lastCommand = prior?.commandId ?? witness?.commandId ?? null;
  const commandId = sha256hex(JSON.stringify(["code-host", taskId, principalId, now, lastCommand]));
  const waiting = prior && witness?.commandId !== prior.commandId &&
    !acknowledgements.some(ack => ack.commandId === prior.commandId) && now - prior.sentAt < ACK_WAIT_MS;
  let retired: CodeHostDelivery["retired"];
  if (status === "departed") {
    retired = "withdrawn";
  } else {
    try {
      const { sealed, expiresAt } = await ports.codeHost.fetch({
        conductionId: taskId, environmentPublicKey, commandId,
        ...(!holder && { principalId }),
        ...(witness?.status === "expired" && witness.expiresAt && { observedExpiredAt: witness.expiresAt }),
      });
      const sameExpiry = (previous: string | null | undefined) => previous != null && Date.parse(previous) === Date.parse(expiresAt);
      if ((waiting && sameExpiry(prior.expiresAt)) ||
          (!prior?.retired && witness?.status === "configured" && sameExpiry(witness.expiresAt))) return;
      await ports.lane.sendCommand(address, {
        version: SUPERVISOR_PROTOCOL_VERSION, kind: CODE_HOST_FACET_COMMAND_KIND, commandId, principalId, sealed,
        ...(status === "solo" && { defaultForMachineUser: true }),
      });
      return { commandId, expiresAt, sentAt: now };
    } catch (error) {
      if (!(error instanceof PortRefusal)) throw error;
      if (error.kind === "connection-absent" || error.kind === "allocation-absent") retired = "withdrawn";
      else if (error.kind === "connection-expired") retired = "expired";
      else throw error;
    }
  }

  if ((!prior && !witness && retired === "withdrawn") ||
      (waiting && prior.retired === retired) ||
      (witness?.status === retired && (!prior || prior.retired === retired))) return;
  await ports.lane.sendCommand(address, {
    version: SUPERVISOR_PROTOCOL_VERSION, kind: RETIRE_CODE_HOST_COMMAND_KIND, commandId, principalId,
    ...(retired === "expired" && { reason: "connection-expired" }),
  });
  return { commandId, expiresAt: null, sentAt: now, retired };
}
