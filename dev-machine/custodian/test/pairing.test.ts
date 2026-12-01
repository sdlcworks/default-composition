// sdlc:claim node:dev-machine-custodian
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sealPairing } from "../../../ade-compositions/t3-code/supervisor/pairing/seal.ts";
import { FileStateStore } from "../src/adapters/file-state.ts";
import { PAIRING_WAIT_SECONDS } from "../src/constants.ts";
import { converge } from "../src/converge.ts";
import { act, fakes, now, span, testimony, world } from "./fakes.ts";

const sentinel = "https://member-machine.invalid/pairing-secret-sentinel";

test("opens the real supervisor envelope once, deletes it and only relays the link to the demanding session", async t => {
  const request = act("pairing", "pair-demand");
  const view = world({ acts: [request] }, { spans: [span("executing")], testimony: testimony(), testimonyAgeSeconds: 0 });
  const fixture = fakes(view);
  const directory = await mkdtemp(join(tmpdir(), "custodian-pairing-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "state.json");
  fixture.ports.state = new FileStateStore(directory);
  const logs: string[] = [];
  const report = (line: string) => logs.push(line);
  await converge(fixture.ports, view, report);
  assert.ok((await fixture.ports.state.read()).pairing[request.actId]);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  const command = fixture.commands[0];
  assert.equal(command.kind, "pairing-mint");
  fixture.pairing.set(command.commandId, sealPairing(sentinel, command.recipientPublicKey, command.commandId));
  view.acts = [{ ...request, sessionRef: "replayed-session" }];
  await converge(fixture.ports, view, report);
  assert.equal(fixture.delivered.length, 0);
  assert.equal(fixture.pairing.size, 1);
  view.acts = [request];
  await converge(fixture.ports, view, report);
  await converge(fixture.ports, view, report);
  assert.equal(fixture.commands.length, 1);
  assert.equal(fixture.pairing.size, 0);
  const stored = await fixture.ports.state.read();
  assert.deepEqual(stored.pairing, {});
  assert.deepEqual(fixture.delivered, [{ sessionRef: request.sessionRef, link: sentinel }]);
  assert.deepEqual(fixture.acknowledgements, [{ actId: request.actId, outcome: { kind: "served" } }]);
  assert.equal(JSON.stringify([await readFile(path, "utf8"), fixture.published, logs]).includes(sentinel), false);
});

test("timeout removes the key, refuses the act, and deletes a later sealed result unread", async () => {
  const view = world({ acts: [act("pairing")] }, { spans: [span("executing")], testimony: testimony(), testimonyAgeSeconds: 0 });
  const fixture = fakes(view);
  await converge(fixture.ports, view);
  view.nowMs = now + PAIRING_WAIT_SECONDS * 1000;
  await converge(fixture.ports, view);
  assert.deepEqual((await fixture.ports.state.read()).pairing, {});
  assert.deepEqual(fixture.acknowledgements, [{ actId: "pairing", outcome: { kind: "refused", name: "pairing-timeout" } }]);
  fixture.pairing.set(fixture.commands[0].commandId, new Uint8Array([1, 2, 3]));
  await converge(fixture.ports, view);
  assert.equal(fixture.pairing.size, 0);
  assert.deepEqual(fixture.delivered, []);
});

test("a parked or unready machine refuses pairing without minting", async () => {
  for (const machine of [{ spans: [span("suspended")], testimony: testimony() }, { spans: [span("executing")] }]) {
    const view = world({ acts: [act("pairing")] }, machine);
    const fixture = fakes(view);
    await converge(fixture.ports, view);
    assert.deepEqual(fixture.acknowledgements, [{ actId: "pairing", outcome: { kind: "refused", name: "machine-not-running" } }]);
    assert.deepEqual(fixture.commands, []);
  }
});
