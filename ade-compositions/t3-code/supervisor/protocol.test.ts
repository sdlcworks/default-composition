// sdlc:claim node:ade-resident-supervisor
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import {
  parseCommand, parseTestimony, newestAcknowledgements, SUPERVISOR_COMMAND_KEY,
  SUPERVISOR_COMMAND_KINDS, type SupervisorTestimony, type Acknowledgement,
} from "./protocol.ts";

const at = "2026-11-30T11:00:00.000Z";

test("SC-1 lifecycle commands accept only their declared fields and values", () => {
  const version = 1;
  const commandId = "a-command";
  const publicKey = generateKeyPairSync("x25519").publicKey.export({ format: "der", type: "spki" }).toString("base64");
  const sealed = {
    version, commandId, ephemeralPublicKey: publicKey, nonce: Buffer.alloc(12).toString("base64"),
    ciphertext: Buffer.from("fixture").toString("base64"), tag: Buffer.alloc(16).toString("base64"),
  };
  const commands = [
    { version, commandId, kind: "pause", graceMilliseconds: 0 },
    { version, commandId, kind: "resume" },
    { version, commandId, kind: "cancel", graceMilliseconds: 5000 },
    { version, commandId, kind: "pairing-mint", recipientPublicKey: publicKey, ttlSeconds: 60, label: "device" },
    { version, commandId, kind: "retire-provider-instance", providerKey: "xai" },
    { version, commandId, kind: "provided-cognition-facet", sealed },
    { version, commandId, kind: "member-code-host-facet", sealed },
    { version, commandId, kind: "retire-code-host-facet", principalId: "principal" },
  ];
  assert.equal(SUPERVISOR_COMMAND_KEY, "supervisor/commands/{lane}/{seq20}.json");
  assert.deepEqual(SUPERVISOR_COMMAND_KINDS, commands.map(({ kind }) => kind));
  for (const command of commands) {
    assert.deepEqual(parseCommand(command), command);
    assert.throws(() => parseCommand({ ...command, extra: true }));
  }
  assert.throws(() => parseCommand({ ...commands[0], graceMilliseconds: Infinity }));
  assert.throws(() => parseCommand({ ...commands[3], recipientPublicKey: publicKey.slice(0, -1) }));
  assert.deepEqual(parseCommand({ ...commands[3], principalId: "co-worker" }), { ...commands[3], principalId: "co-worker" });
  assert.throws(() => parseCommand({ ...commands[3], principalId: " " }));
  assert.throws(() => parseCommand({ ...commands[3], label: "x".repeat(513) }));
  assert.throws(() => parseCommand({ ...commands[1], commandId: "../outside" }));
});

test("SC-1 testimony enforces exact nested shapes, timestamp and sequence bounds", () => {
  const signal = { state: "unknown", reason: "starting", lastActivityAt: null } as const;
  const testimony: SupervisorTestimony = {
    version: 1, sequence: 3, reportedAt: at, bootId: "boot-id",
    readiness: { state: "starting", ade: { kind: "t3-code", version: "1.2.3" }, listen: null },
    activity: { orchestration: signal, terminal: signal, whole: "unknown", idleSince: null },
    restElection: null, pairing: [], cognition: { observability: "unavailable", instances: [] },
    acknowledgements: [],
  };
  assert.deepEqual(parseTestimony(testimony, 2), testimony);
  assert.throws(() => parseTestimony(testimony, 3), /testimony-sequence/);
  assert.throws(() => parseTestimony({ ...testimony, bootId: "x".repeat(513) }), /testimony-field-oversized/);
  assert.throws(() => parseTestimony({ ...testimony, reportedAt: "yesterday" }));
  assert.throws(() => parseTestimony({ ...testimony, reportedAt: "2026-02-30T00:00:00Z" }));
  assert.throws(() => parseTestimony({ ...testimony, cognition: { ...testimony.cognition, extra: true } }));
});

test("SC-1 reports the newest 64 acknowledgements with unique command IDs", () => {
  const acks: Acknowledgement[] = Array.from({ length: 66 }, (_, i) => ({
    commandId: String(i), lane: "custodian", kind: "resume", acknowledgedAt: at, outcome: "accepted", detail: null,
  }));
  const latest = { ...acks[3], detail: "last" };
  const actual = newestAcknowledgements([...acks, latest]);
  assert.equal(actual.length, 64);
  assert.equal(actual[0].commandId, "2");
  assert.deepEqual(actual.at(-1), latest);
  assert.equal(new Set(actual.map(({ commandId }) => commandId)).size, 64);
});
