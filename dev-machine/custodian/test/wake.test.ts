// sdlc:claim node:dev-machine-custodian
import assert from "node:assert/strict";
import { test } from "node:test";
import { decide } from "../src/decide.ts";
import { act, now, span, world } from "./fakes.ts";

test("an interrupted span resumes under its remaining horizon", () => {
  const start = act("start");
  const actions = decide(world({ acts: [start] }, { spans: [span("suspended")] }));
  assert.deepEqual(actions.filter(action => action.kind === "Resume").map(action => [action.taskId, action.act]), [["task-1", start]]);
  assert.equal(actions.some(action => action.kind === "RenewAndResume"), false);
});

test("exhausted authority is renewed only with the witnessed member act and configured ceiling", () => {
  const actions = decide(world({ acts: [act("arrival", "wake-act")] }, {
    spans: [span("disrupted", { horizonRemainingSeconds: 0 })],
  }));
  assert.deepEqual(actions.filter(action => action.kind === "RenewAndResume").map(action => [action.demand, action.grantSeconds]), [
    [{ kind: "member-machine-act", coordinate: "wake-act" }, 7200],
  ]);
});

test("time and broker information do not summon a parked machine", () => {
  const actions = decide(world({ nowMs: now + 100_000_000, brokerAddress: "https://broker.example" }, {
    spans: [span("suspended", { horizonRemainingSeconds: 0 })],
  }));
  assert.equal(actions.some(action => ["Resume", "RenewAndResume", "OpenAndDispatch", "Retire"].includes(action.kind)), false);
});

test("an unwitnessed horizon renews authority on arrival instead of refusing", () => {
  const wake = act("arrival", "wake-null-act");
  const actions = decide(world({ acts: [wake] }, {
    spans: [span("suspended", { horizonRemainingSeconds: null })],
  }));
  assert.deepEqual(actions.filter(action => action.kind === "RenewAndResume").map(action => [action.taskId, action.demand, action.grantSeconds]), [
    ["task-1", { kind: "member-machine-act", coordinate: "wake-null-act" }, 7200],
  ]);
  assert.equal(actions.some(action => action.kind === "Resume"), false);
});
