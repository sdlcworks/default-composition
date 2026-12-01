import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { BrokerHttpRegistrar } from "./adapters/broker-http.ts";
import { FileStateStore } from "./adapters/file-state.ts";
import { createPlatformPorts, platformConfig } from "./adapters/platform.ts";
import { assertPortsWired, unwiredPlatformPorts, type PlatformPorts } from "./adapters/unwired.ts";
import { S3LaneClient } from "./channel/s3-lane-client.ts";
import { STATE_DIR_ENV, TICK_SECONDS } from "./constants.ts";
import { converge, readWorld } from "./converge.ts";
import type { World } from "./model.ts";
import { PortRefusal, PortUnwired, type Ports } from "./ports.ts";

type RunOptions = Pick<World, "upgradeEnabled" | "brokerAddress" | "brokerMachineDomain"> & {
  signal?: AbortSignal;
  report?: (event: string) => void;
};

export async function runCustodian(ports: Ports, {
  signal, report = console.error, ...options
}: RunOptions = {}): Promise<void> {
  assertPortsWired(ports);
  while (!signal?.aborted) {
    try {
      await converge(ports, await readWorld(ports, options), report);
    } catch (error) {
      if (error instanceof PortUnwired || error instanceof PortRefusal) throw error;
      report("custodian-tick-retry");
    }
    try {
      await setTimeout(TICK_SECONDS * 1000, undefined, { signal });
    } catch (error) {
      if (!signal?.aborted) throw error;
    }
  }
}

export async function main(
  env: NodeJS.ProcessEnv = process.env, platform?: PlatformPorts,
): Promise<void> {
  platform ??= env.CUSTODIAN_PLATFORM_URL === undefined
    ? unwiredPlatformPorts()
    : createPlatformPorts(platformConfig(env));
  assertPortsWired(platform);
  const adminUrl = env.BROKER_ADMIN_URL;
  const adminToken = env.BROKER_ADMIN_TOKEN;
  const directory = env[STATE_DIR_ENV];
  if (!adminUrl) throw new Error("custodian-broker-admin-url-absent");
  if (!adminToken) throw new Error("custodian-broker-admin-token-absent");
  if (!directory) throw new Error("custodian-state-dir-absent");

  await runCustodian({
    ...platform,
    lane: new S3LaneClient(undefined, console.error),
    broker: new BrokerHttpRegistrar(adminUrl, adminToken),
    clock: { now: Date.now },
    state: new FileStateStore(directory),
  }, { upgradeEnabled: env.UPGRADE_ENABLED === "true", brokerMachineDomain: env.BROKER_MACHINE_DOMAIN });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof PortUnwired || error instanceof PortRefusal ? error.message : "custodian-startup-refused");
    process.exitCode = 1;
  });
}
