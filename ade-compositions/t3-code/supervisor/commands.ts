import type { KeyObject } from "node:crypto";
import type { IdlenessWindow } from "./activity/idleness.ts";
import type { CommandDelivery } from "./channel/lane.ts";
import { FacetError, parseFacet, type ProviderInstanceSeeder } from "./cognition/seed.ts";
import { PairingOutputError } from "./pairing/mint.ts";
import { FACET_BOX_CONTEXT, openEnvelope, sealPairing } from "./pairing/seal.ts";
import { FACET_COMMAND_KIND, type Acknowledgement, type Command, type Lane } from "./protocol.ts";
import type { TestimonyState } from "./testimony.ts";

export type CommandContext = {
  testimony: TestimonyState;
  idleness: IdlenessWindow;
  seeder: ProviderInstanceSeeder;
  privateKey: KeyObject;
  now: () => number;
  setPaused: (paused: boolean) => boolean;
  sync: () => Promise<void>;
  writeTestimony: () => Promise<void>;
  resume: () => Promise<void>;
  startCancel: (graceMilliseconds: number) => void;
  stopService: () => Promise<void>;
  mint: (ttlSeconds: number, label: string) => Promise<Buffer>;
  writePairingObject: (commandId: string, body: Uint8Array) => Promise<void>;
};

function safeErrorName(error: unknown): string {
  if (error instanceof TypeError) return "TypeError";
  if (error instanceof RangeError) return "RangeError";
  if (error instanceof SyntaxError) return "SyntaxError";
  if (error instanceof Error) return "Error";
  return "command-failed";
}

function acknowledgement(commandId: string, kind: Acknowledgement["kind"], lane: Lane, detail: string | null, now: number): Acknowledgement {
  return {
    commandId, kind, lane, detail, acknowledgedAt: new Date(now).toISOString(),
    outcome: detail === null ? "accepted" : "refused",
  };
}

async function pair(command: Extract<Command, { kind: "pairing-mint" }>, ctx: CommandContext): Promise<string | null> {
  let link: Buffer | undefined;
  let detail: string | null = null;
  const at = ctx.now();
  try {
    link = await ctx.mint(command.ttlSeconds, command.label);
    const sealed = sealPairing(link, command.recipientPublicKey, command.commandId);
    await ctx.writePairingObject(command.commandId, sealed);
  } catch (error) {
    detail = error instanceof PairingOutputError ? error.message : "pairing-mint-failed";
  } finally {
    link?.fill(0);
  }
  ctx.testimony.pairing.push({
    commandId: command.commandId,
    outcome: detail === null ? "minted" : "refused",
    at: new Date(at).toISOString(),
    expiresAt: detail === null ? new Date(at + command.ttlSeconds * 1000).toISOString() : null,
    detail,
  });
  return detail;
}

async function applyFacet(command: Extract<Command, { kind: typeof FACET_COMMAND_KIND }>, ctx: CommandContext): Promise<string | null> {
  let plaintext: Buffer;
  try {
    plaintext = openEnvelope(command.sealed, ctx.privateKey, command.commandId, FACET_BOX_CONTEXT);
  } catch {
    return "facet-envelope-refused";
  }
  try {
    const facet = parseFacet(new TextDecoder("utf-8", { fatal: true }).decode(plaintext));
    try {
      const instances = await ctx.seeder.apply(facet);
      ctx.testimony.recordInstances(instances);
      return instances.some(instance => instance.status === "failed") ? "facet-configuration-refused" : null;
    } finally {
      facet.facets.length = 0;
    }
  } catch (error) {
    return error instanceof FacetError ? error.message : "facet-configuration-refused";
  } finally {
    plaintext.fill(0);
  }
}

async function handle(command: Command, ctx: CommandContext): Promise<string | null> {
  switch (command.kind) {
    case "pause": {
      const wasPaused = ctx.setPaused(true);
      try {
        await ctx.sync();
        await ctx.writeTestimony();
      } catch (error) {
        ctx.setPaused(wasPaused);
        throw error;
      }
      return null;
    }
    case "resume":
      ctx.idleness.reset();
      ctx.testimony.clearActivity();
      await ctx.resume();
      ctx.setPaused(false);
      return null;
    case "cancel":
      ctx.startCancel(command.graceMilliseconds);
      ctx.setPaused(true);
      try {
        await ctx.stopService();
      } finally {
        ctx.testimony.readiness = { ...ctx.testimony.readiness, state: "degraded", listen: null };
        ctx.idleness.setReady(false);
        ctx.testimony.clearActivity();
        try {
          await ctx.sync();
        } finally {
          await ctx.writeTestimony();
        }
      }
      return null;
    case "pairing-mint":
      return pair(command, ctx);
    case "retire-provider-instance": {
      const result = await ctx.seeder.retire(command.providerKey);
      if (!result.retired) return "instance-not-retired";
      ctx.testimony.retireInstance(command.providerKey, result.instanceId);
      return null;
    }
    case FACET_COMMAND_KIND:
      return applyFacet(command, ctx);
  }
}

export async function dispatch(command: Command, lane: Lane, ctx: CommandContext): Promise<Acknowledgement> {
  const detail = await handle(command, ctx).catch(safeErrorName);
  return acknowledgement(command.commandId, command.kind, lane, detail, ctx.now());
}

export class CommandConsumer {
  readonly afterSequence: Record<Lane, number> = { realization: 0, custodian: 0 };
  readonly #acknowledgements = new Map<string, Acknowledgement>();
  #pending: Promise<Acknowledgement | null> = Promise.resolve(null);

  consume(delivery: CommandDelivery, ctx: CommandContext): Promise<Acknowledgement | null> {
    const receipt = this.#pending.then(() => this.#consume(delivery, ctx));
    this.#pending = receipt.catch(() => null);
    return receipt;
  }

  async #consume(delivery: CommandDelivery, ctx: CommandContext): Promise<Acknowledgement | null> {
    const { lane, sequence } = delivery;
    const commandId = delivery.command === null ? delivery.commandId : delivery.command.commandId;
    const previous = this.#acknowledgements.get(commandId);
    if (sequence <= this.afterSequence[lane]) return previous ?? null;
    const ack = previous ?? (delivery.command === null
      ? acknowledgement(commandId, delivery.kind, lane, "command-malformed", ctx.now())
      : await dispatch(delivery.command, lane, ctx));
    this.afterSequence[lane] = sequence;
    this.#acknowledgements.set(commandId, ack);
    ctx.testimony.acknowledge(ack);
    return ack;
  }
}
