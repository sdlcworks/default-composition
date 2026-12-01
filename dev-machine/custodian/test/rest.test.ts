// sdlc:claim node:dev-machine-custodian
import assert from "node:assert/strict";
import { test } from "node:test";
import { decide } from "../src/decide.ts";
import { at, now, span, testimony, world } from "./fakes.ts";

test("the executing resident's election suspends with the election as basis", () => {
  const actions = decide(world({}, {
    spans: [span("executing")],
    testimony: testimony({ restElection: { electedAt: at, horizonSeconds: 900, idleSince: at } }),
    testimonyAgeSeconds: 0,
  }));
  assert.deepEqual(actions.filter(action => action.kind === "Suspend").map(action => action.basis), ["rest-election"]);
});

test("fresh unelected testimony leaves execution alone and lapsed testimony suspends without retirement", () => {
  for (const age of [0, 59, 60, 61]) {
    const actions = decide(world({}, { spans: [span("executing")], testimony: testimony(), testimonyAgeSeconds: age }));
    assert.deepEqual(actions.filter(action => action.kind === "Suspend").map(action => action.basis), age > 60 ? ["witness-lapse"] : []);
    assert.equal(actions.some(action => action.kind === "Retire"), false);
  }
});

test("a missing witness receives the whole startup grace interval", () => {
  for (const elapsed of [599, 600, 601]) {
    const actions = decide(world({ nowMs: now + elapsed * 1000 }, { spans: [span("executing")] }));
    assert.deepEqual(actions.filter(action => action.kind === "Suspend").map(action => action.basis), elapsed > 600 ? ["witness-lapse"] : []);
  }
});
