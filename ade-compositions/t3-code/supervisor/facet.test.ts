// sdlc:claim node:ade-resident-supervisor
import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { commandKey, createFilesystemChannel } from "./channel/lane.ts";
import { UnavailableConsumption } from "./cognition/consumption.ts";
import { parseFacet, UndiscoveredSeeder } from "./cognition/seed.ts";
import { loadConfig } from "./config.ts";
import { runSupervisor } from "./main.ts";
import { bindEnvironmentKey, FACET_BOX_CONTEXT, generateEnvironmentKey, openEnvelope } from "./pairing/seal.ts";
import { FACET_COMMAND_KIND, parseCommand, parseTestimony, type SupervisorTestimony } from "./protocol.ts";
import { configureAndStart, ensureInstalled, stopService, type Runner } from "./t3/service.ts";

const qaGoFixture = {
  "privateKey": "MC4CAQAwBQYDK2VuBCIEIGwfoZ3En5PPnqUAymLC1D0qci6LhsMvRP3v7vVfXL48",
  "wrongKey": "MC4CAQAwBQYDK2VuBCIEIFMV7ExPLTKS60K/GwuzX0hg1z//GHoXK84j18qIEnCp",
  "envelopes": [
    {
      "version": 1,
      "commandId": "go-e2-facet",
      "ephemeralPublicKey": "MCowBQYDK2VuAyEAVJIIVTbSQ7BEwCLFlz6Zk1i5YdnqLx1ARlyCmb/YxH4=",
      "nonce": "nBgCH571T9tyJykK",
      "ciphertext": "5eNqs/jZfWCzcYd1eSOUbhDIhQIy0uVClA7RGvWC8yw9uPpcy1CQQcVaUM9/R3N8eR9sdKB3/7Boy5Y0Yw4WPquH5oC41s0HjFhe99U6XbSDO1Yv0o+hw5+gf7K1lAQBONDkxdw1RHdzGO2p",
      "tag": "EStO2IR5xC8AMcuuanMDrw=="
    },
    {
      "version": 1,
      "commandId": "go-e2-facet",
      "ephemeralPublicKey": "MCowBQYDK2VuAyEAaOo5MAE9hXE2OtVTpOQ3wiCj3JycUuqmzLo7ZR8dKBA=",
      "nonce": "U5b4w1jNgONNyJtV",
      "ciphertext": "v1BFDaJlxIC5eOozWwRVIiN2OlJuxBjyWsNuuwl5AtqTKuLXHl/WpeKBiTcYSNrG9SPtfA==",
      "tag": "530uA/eb7ZuxjZrK5Ptb6Q=="
    }
  ]
};

const expected = [
  { facets: [{ provider: "anthropic_api", api_key: "test-anthropic" }, { provider: "xai", api_key: "test-xai" }] },
  { facets: [{ provider: "xai", api_key: "test-xai" }] },
];
const key = (encoded: string) => createPrivateKey({ key: Buffer.from(encoded, "base64"), format: "der", type: "pkcs8" });
const environmentKey = {
  privateKey: key(qaGoFixture.privateKey),
  publicKey: createPublicKey(key(qaGoFixture.privateKey)).export({ format: "der", type: "spki" }).toString("base64"),
};

test("the QA providedcustody cross-fixture opens both Go envelopes and refuses a wrong key or command ID", () => {
  for (const [index, envelope] of qaGoFixture.envelopes.entries()) {
    const command = parseCommand({ version: 1, kind: FACET_COMMAND_KIND, commandId: envelope.commandId, sealed: envelope });
    assert.equal(command.kind, FACET_COMMAND_KIND);
    const plaintext = openEnvelope(command.sealed, environmentKey.privateKey, command.commandId, FACET_BOX_CONTEXT);
    try {
      assert.equal(plaintext.toString("utf8"), JSON.stringify(expected[index]));
      assert.deepEqual(parseFacet(plaintext.toString("utf8")), expected[index]);
    } finally {
      plaintext.fill(0);
    }
    assert.throws(() => openEnvelope(envelope, key(qaGoFixture.wrongKey), envelope.commandId, FACET_BOX_CONTEXT));
    assert.throws(() => openEnvelope(envelope, environmentKey.privateKey, "wrong", FACET_BOX_CONTEXT));
    assert.throws(() => openEnvelope({ ...envelope, commandId: "wrong" }, environmentKey.privateKey, "wrong", FACET_BOX_CONTEXT));
  }
});

test("facet parsing refuses unknown or duplicate providers, empty keys and unknown fields", () => {
  assert.deepEqual(parseFacet('{"facets":[]}'), { facets: [] });
  assert.throws(() => parseFacet('{"facets":[{"provider":"other","api_key":"sensitive"}]}'), /facet-provider-unsupported/);
  assert.throws(() => parseFacet('{"facets":[{"provider":"xai","api_key":" "}]}'), /facet-key-absent:xai/);
  assert.throws(() => parseFacet('{"facets":[{"provider":"xai","api_key":"x","extra":"ordinary"}]}'), /facet-malformed/);
  assert.throws(() => parseFacet('{"facets":[{"provider":"xai","api_key":"x"},{"provider":"xai","api_key":"y"}]}'), /facet-provider-duplicate:xai/);
});

test("the boot window refuses a conflicting span key and admits fresh keys in new spans", async t => {
  const root = await mkdtemp(join(tmpdir(), "span-key-test-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  await bindEnvironmentKey(root, "run-one", environmentKey.publicKey);
  await bindEnvironmentKey(root, "run-one", environmentKey.publicKey);
  const other = generateEnvironmentKey();
  await assert.rejects(bindEnvironmentKey(root, "run-one", other.publicKey), /environment-key-conflict/);
  await bindEnvironmentKey(root, "run-two", other.publicKey);
});

test("a supervisor boots and consumes a sealed facet without putting material in testimony, executables or carriage", async t => {
  const root = await mkdtemp(join(tmpdir(), "sealed-boot-test-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const config = loadConfig({
    SDLC_TASK_INPUT_PATH: "/fixture/input.json",
    SUPERVISOR_T3_VERSION: "1.2.3",
    SUPERVISOR_BIN_T3_ARCHIVE: "/fixture/t3.tar.gz",
    SUPERVISOR_BIN_AWS: "/fixture/aws",
    SUPERVISOR_BIN_RUNUSER: "/fixture/runuser",
    SUPERVISOR_BIN_SYSTEMCTL: "/fixture/systemctl",
    SUPERVISOR_BIN_LOGINCTL: "/fixture/loginctl",
    SUPERVISOR_BIN_TAR: "/fixture/tar",
    SUPERVISOR_BIN_SYNC: "/fixture/sync",
  }, () => '{"machine_key":"machine","rest_horizon_seconds":60}');
  const user = { name: "devbox", home: "/home/devbox", uid: 1001 };
  const address = "10.0.1.23";
  const commandArgs: string[][] = [];
  const run: Runner = async (file, args) => {
    commandArgs.push([file, ...args]);
    if (args.includes("--version")) return "t3 1.2.3";
    return "T3CODE_HOST=" + address;
  };
  const request: typeof fetch = async () => Response.json({ environmentId: "fixture-environment" });
  const envelope = qaGoFixture.envelopes[0];
  const writeCommand = async (relativePath: string, command: object) => {
    const path = join(root, relativePath);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(command), { flag: "wx" });
  };
  const filesystem = createFilesystemChannel(root);
  const writes: SupervisorTestimony[] = [];
  const channel = {
    ...filesystem,
    async writeTestimony(testimony: SupervisorTestimony) {
      writes.push(parseTestimony(testimony, writes.at(-1)?.sequence));
      await filesystem.writeTestimony(testimony);
      if (testimony.sequence === 1) {
        await writeCommand(commandKey("custodian", 1), {
          version: 1, commandId: envelope.commandId, kind: FACET_COMMAND_KIND, sealed: envelope,
        });
      }
      if (testimony.acknowledgements.some(ack => ack.commandId === envelope.commandId) &&
          testimony.acknowledgements.every(ack => ack.commandId !== "cancel") &&
          !writes.slice(0, -1).some(write => write.acknowledgements.some(ack => ack.commandId === envelope.commandId))) {
        await writeCommand(commandKey("realization", 1), { version: 1, commandId: "cancel", kind: "cancel", graceMilliseconds: 1000 });
      }
    },
  };
  let now = Date.parse("2026-11-30T12:00:00.000Z");
  let ticks = 0;
  const signal = { state: "inactive", reason: "fixture-idle", lastActivityAt: null } as const;
  await runSupervisor(config, {
    bootId: "fixture-boot", environmentKey, channel,
    seeder: new UndiscoveredSeeder(), consumption: new UnavailableConsumption(),
    install: () => ensureInstalled(config, user, { run }),
    address: async () => address,
    serve: host => configureAndStart(config, user, host, { run, fetch: request }),
    stopService: () => stopService(config, user, run),
    startRelay: async () => async () => {},
    readOrchestration: async () => signal,
    observeTerminal: async () => signal,
    mint: async () => { throw new Error("unexpected pairing"); },
    sync: async () => { await run(config.binSync, []); },
    startCancel: () => {},
    now: () => now,
    wait: async ms => { assert(++ticks < 5, "supervisor must settle the cancel"); now += ms; },
    report: reason => assert.fail(reason),
  });
  assert.equal(writes[0].readiness.state, "starting");
  assert(writes.some(write => write.readiness.state === "ready"));
  assert(writes.every(write => write.environmentPublicKey === environmentKey.publicKey));
  const final = writes.at(-1)!;
  assert.equal(final.cognition.observability, "unavailable");
  assert.deepEqual(final.cognition.instances.map(({ providerKey, status, detail }) => [providerKey, status, detail]), [
    ["anthropic_api", "failed", "seeding-surface-undiscovered"], ["xai", "failed", "seeding-surface-undiscovered"],
  ]);
  assert.equal(final.acknowledgements.find(ack => ack.commandId === envelope.commandId)?.detail, "facet-configuration-refused");
  assert.equal(final.acknowledgements.at(-1)?.commandId, "cancel");
  const files = await readdir(root, { recursive: true });
  const filesystemText: string[] = [];
  for (const name of files) {
    const path = join(root, name);
    if ((await stat(path)).isFile()) filesystemText.push(await readFile(path, "utf8"));
  }
  for (const sentinel of ["test-xai", "test-anthropic"]) {
    assert(!JSON.stringify(writes).includes(sentinel));
    assert(commandArgs.every(args => args.every(arg => !arg.includes(sentinel))));
    assert(filesystemText.every(file => !file.includes(sentinel)));
  }
});
