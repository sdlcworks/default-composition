// sdlc:claim node:dev-machine-custodian
import assert from "node:assert/strict";
import { test } from "node:test";
import { converge } from "../src/converge.ts";
import { decide } from "../src/decide.ts";
import { act, allocation, fakes, release, span, world } from "./fakes.ts";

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
