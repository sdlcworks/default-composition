import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { SupervisorConfig } from "../config.ts";
import { isRecord, SUPERVISOR_LANES, SUPERVISOR_TESTIMONY_KEY } from "../protocol.ts";
import { commandFiles, commandKey, commandPrefix, pairingKey, readCommand, type CommandDelivery, type SupervisorChannel } from "./lane.ts";

const exec = promisify(execFile);

export function createS3Channel(config: Pick<SupervisorConfig, "deliveryPath" | "binAws">, region: string): SupervisorChannel {
  const delivery: unknown = JSON.parse(readFileSync(config.deliveryPath, "utf8"));
  const carriage = isRecord(delivery) ? delivery.carriage : undefined;
  if (!isRecord(carriage) || typeof carriage.bucket !== "string" || !carriage.bucket ||
      typeof carriage.runPrefix !== "string" || !carriage.runPrefix || carriage.runPrefix.endsWith("/")) {
    throw new Error("supervisor-carriage-malformed");
  }
  const { bucket, runPrefix } = carriage;
  const key = (suffix: string): string => runPrefix + "/" + suffix;
  const aws = async (operation: string, args: string[]): Promise<string> => {
    try {
      const { stdout } = await exec(config.binAws, ["s3api", operation, "--bucket", bucket, ...args], {
        env: { ...process.env, AWS_REGION: region, AWS_DEFAULT_REGION: region, AWS_PAGER: "", AWS_OUTPUT: "json" },
        maxBuffer: 16 * 1024 * 1024,
        timeout: 15_000,
      });
      return stdout;
    } catch {
      throw new Error("supervisor-carriage-" + operation + "-failed");
    }
  };

  const withBody = async <T>(run: (path: string) => Promise<T>): Promise<T> => {
    const dir = await mkdtemp(join(tmpdir(), "ade-supervisor-"));
    try {
      return await run(join(dir, "body"));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };

  const put = (suffix: string, body: string | Uint8Array, extra: string[] = []): Promise<void> => withBody(async path => {
    await writeFile(path, body, { mode: 0o600 });
    await aws("put-object", ["--key", key(suffix), "--body", path, ...extra]);
  });

  return {
    async readCommands(afterSequence) {
      const listings = [];
      for (const lane of SUPERVISOR_LANES) {
        const prefix = key(commandPrefix(lane));
        const listing: unknown = JSON.parse(await aws("list-objects-v2", [
          "--prefix", prefix, "--start-after", key(commandKey(lane, afterSequence[lane])),
        ]));
        if (!isRecord(listing) || (listing.Contents !== undefined && !Array.isArray(listing.Contents))) {
          throw new Error("supervisor-carriage-list-malformed");
        }
        const names = (listing.Contents ?? []).flatMap(row =>
          isRecord(row) && typeof row.Key === "string" && row.Key.startsWith(prefix) ? [row.Key.slice(prefix.length)] : []);
        listings.push({ lane, prefix, files: commandFiles(names, afterSequence[lane]) });
      }
      const commands: CommandDelivery[] = [];
      for (const { lane, prefix, files } of listings) {
        for (const { name, sequence } of files) {
          commands.push(await withBody(async path => {
            await aws("get-object", ["--key", prefix + name, path]);
            return readCommand(path, lane, sequence);
          }));
        }
      }
      return commands;
    },
    writeTestimony: testimony => put(SUPERVISOR_TESTIMONY_KEY, JSON.stringify(testimony)),
    writePairingObject: async (commandId, body) => put(pairingKey(commandId), body, ["--if-none-match", "*"]),
  };
}
