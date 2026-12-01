// sdlc:claim node:ade-resident-supervisor
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createFilesystemChannel } from "./channel/lane.ts";
import { createS3Channel } from "./channel/s3-lane.ts";
import type { SupervisorTestimony } from "./protocol.ts";

const resume = { version: 1, commandId: "resuming", kind: "resume" };
const bad = { ...resume, commandId: "malformed", extra: true };
const prefix = "run-prefix";
const realization = prefix + "/supervisor/commands/realization/";
const custodian = prefix + "/supervisor/commands/custodian/";
const padded = "0000000000000000000";
const status = { sequence: 1 } as SupervisorTestimony;

test("S3 lists from each cursor and writes testimony and pairing with the declared atomicity", async t => {
  const dir = await mkdtemp(join(tmpdir(), "s3-lane-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const aws = join(dir, "aws");
  const log = join(dir, "calls");
  const deliveryPath = join(dir, "delivery.json");
  await writeFile(deliveryPath, JSON.stringify({ carriage: { bucket: "carriage-bucket", runPrefix: prefix } }));
  await writeFile(aws, '#!' + process.execPath + '\n' + `
const fs = require("node:fs");
const args = process.argv.slice(2);
const get = flag => args[args.indexOf(flag) + 1];
const key = get("--key");
const body = args.includes("--body") ? fs.readFileSync(get("--body"), "utf8") : undefined;
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, region: process.env.AWS_REGION, body }) + "\\n");
switch (args[1]) {
  case "list-objects-v2":
    process.stdout.write(JSON.stringify({ Contents: get("--prefix") === ${JSON.stringify(realization)}
      ? [{ Key: ${JSON.stringify(realization + padded + "3.json")} }, { Key: ${JSON.stringify(realization + padded + "2.json")} }]
      : [] }));
    break;
  case "get-object":
    fs.writeFileSync(args.at(-1), key.endsWith("2.json") ? ${JSON.stringify(JSON.stringify(resume))} : ${JSON.stringify(JSON.stringify(bad))});
    break;
}
`, { mode: 0o700 });

  const channel = createS3Channel({ deliveryPath, binAws: aws }, "eu-west-1");
  const commands = await channel.readCommands({ realization: 1, custodian: 0 });
  assert.deepEqual(commands, [
    { lane: "realization", sequence: 2, command: resume },
    { lane: "realization", sequence: 3, command: null, commandId: "malformed", kind: "resume" },
  ]);
  await channel.writeTestimony(status);
  await channel.writePairingObject("a-command", Buffer.from("sealed bytes"));

  const calls = (await readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  const awsBase = ["--bucket", "carriage-bucket"];
  assert.deepEqual(calls[0].args, ["s3api", "list-objects-v2", ...awsBase, "--prefix", realization, "--start-after", realization + padded + "1.json"]);
  assert.deepEqual(calls[1].args, ["s3api", "list-objects-v2", ...awsBase, "--prefix", custodian, "--start-after", custodian + padded + "0.json"]);
  assert.deepEqual(calls[2].args.slice(0, -1), ["s3api", "get-object", ...awsBase, "--key", realization + padded + "2.json"]);
  assert.deepEqual(calls[3].args.slice(0, -1), ["s3api", "get-object", ...awsBase, "--key", realization + padded + "3.json"]);
  assert.deepEqual(calls[4].args.slice(0, -1), ["s3api", "put-object", ...awsBase, "--key", prefix + "/supervisor/testimony.json", "--body"]);
  assert.deepEqual(calls[5].args.slice(-2), ["--if-none-match", "*"]);
  assert.equal(calls[5].args[5], prefix + "/supervisor/pairing/a-command.json");
  assert.equal(calls[4].body, JSON.stringify(status));
  assert.equal(calls[5].body, "sealed bytes");
  assert(calls.every(call => call.region === "eu-west-1"));
});

test("filesystem writes replace testimony and never overwrite a pairing capsule", async t => {
  const dir = await mkdtemp(join(tmpdir(), "fs-lane-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const channel = createFilesystemChannel(dir);
  assert.deepEqual(await channel.readCommands({ realization: 0, custodian: 0 }), []);
  await channel.writeTestimony(status);
  await channel.writeTestimony({ ...status, sequence: 2 });
  assert.deepEqual(JSON.parse(await readFile(join(dir, "supervisor/testimony.json"), "utf8")), { sequence: 2 });
  await channel.writePairingObject("a-command", Buffer.from("original"));
  await assert.rejects(channel.writePairingObject("a-command", Buffer.from("replacement")), { code: "EEXIST" });
  assert.equal(await readFile(join(dir, "supervisor/pairing/a-command.json"), "utf8"), "original");
  await assert.rejects(channel.writePairingObject("../elsewhere", Buffer.from("bad")));
});
