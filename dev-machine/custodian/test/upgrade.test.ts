// sdlc:claim node:dev-machine-custodian
import assert from "node:assert/strict";
import { test } from "node:test";
import { converge } from "../src/converge.ts";
import { decide } from "../src/decide.ts";
import { act, allocation, fakes, key, release, span, testimony, world } from "./fakes.ts";

const previous = { ...release, releaseId: "previous-release" };
const interrupted = () => span("suspended", { composition: previous });

test("the default uses the existing span and a pin-hold is honored with upgrades enabled", () => {
  for (const view of [
    world({ acts: [act("start")] }, { spans: [interrupted()] }),
    world({ upgradeEnabled: true, acts: [act("start")], allocations: [{
      ...allocation, configuration: { ...allocation.configuration, ade_composition: { release: previous.releaseId } },
    }] }, { spans: [interrupted()] }),
  ]) {
    const actions = decide(view);
    assert.equal(actions.some(action => action.kind === "Resume"), true);
    assert.equal(actions.some(action => action.kind === "Retire" || action.kind === "OpenAndDispatch"), false);
  }
});

test("a wake or explicit upgrade opens a successor after terminal retirement is witnessed", async () => {
  for (const kind of ["start", "upgrade"] as const) {
    const view = world({ upgradeEnabled: true, acts: [act(kind)] }, { spans: [interrupted()] });
    const fixture = fakes(view);
    const retire = fixture.ports.tasks.retire;
    fixture.ports.tasks.retire = async () => {};
    await converge(fixture.ports, view);
    assert.deepEqual(fixture.calls, []);
    assert.deepEqual(fixture.acknowledgements, []);
    fixture.ports.tasks.retire = retire;
    await converge(fixture.ports, view);
    assert.deepEqual(fixture.calls[0], ["retire", "task-1", "upgrade"]);
    assert.equal(fixture.calls[1][0], "open");
    assert.equal(view.machines[Object.keys(view.machines)[0]].spans[1].composition?.releaseId, release.releaseId);
    const opening = decide(world({ upgradeEnabled: true, acts: [act(kind)] }, { spans: [interrupted()] }))
      .find(action => action.kind === "OpenAndDispatch");
    assert.equal(opening?.input.continuationOf, "task-1");
  }
});

test("an upgrade wake reports upgrading until the successor is ready", () => {
  const start = act("start");
  const opening = decide(world({ upgradeEnabled: true, acts: [start] }, { spans: [interrupted()] }))
    .find(action => action.kind === "OpenAndDispatch");
  assert.ok(opening?.upgradeFrom);

  const predecessor = span("terminal", { composition: null });
  const successor = span("provisioning", {
    taskId: "task-2", spanIndex: 2, reservationKey: opening.input.reservationKey,
  });
  const view = world({}, { spans: [predecessor, successor] });
  view.state.upgrades[key] = { actId: start.actId, predecessor: opening.upgradeFrom, input: opening.input };
  const presence = () => decide(view).find(action => action.kind === "PublishPresence")?.presence;
  assert.equal(presence()?.wakingProgress, "upgrading");

  predecessor.composition = previous;
  delete view.state.upgrades[key];
  assert.equal(presence()?.wakingProgress, "upgrading");
  successor.state = "executing";
  assert.equal(presence()?.wakingProgress, "upgrading");

  view.machines[key].testimony = testimony();
  assert.equal(presence()?.wakingProgress, "ready");

  view.state.presence[key] = decide(view).find(action => action.kind === "PublishPresence")!.presence;
  view.machines[key].testimony = null;
  successor.state = "suspended";
  view.state.presence[key] = decide(view).find(action => action.kind === "PublishPresence")!.presence;
  successor.state = "executing";
  assert.equal(presence()?.wakingProgress, "booting");
});
