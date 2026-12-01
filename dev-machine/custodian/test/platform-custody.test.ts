// sdlc:claim node:dev-machine-custodian
import assert from "node:assert/strict";
import { test } from "node:test";
import { createPlatformPorts, platformConfig } from "../src/adapters/platform.ts";
import { CONFIDENTIAL_INPUT_COGNITION, DEMAND_KIND_MEMBER_ACT } from "../src/constants.ts";
import { converge } from "../src/converge.ts";
import { runCustodian } from "../src/main.ts";
import type { MemberAct, OpenAndDispatchInput } from "../src/model.ts";
import { machineKey, reservationKey } from "../src/names.ts";
import { PortRefusal, PortTransportFault } from "../src/ports.ts";
import { act, fakes, world } from "./fakes.ts";
import { fakePlatform, rejection, success } from "./platform-server.ts";

const projectId = "project-1";
const organizationId = "customer-1";
const principalId = "member-1";
const at = "2026-12-01T09:00:00Z";
const personalReservation = "machine:customer-1:member-1";
const scopedReservation = personalReservation + ":PX-42";
const packageName = "composition-package-t3-code";
const identity = { organizationId, projectId, principalId, machineReservation: scopedReservation };
const key = machineKey(organizationId, projectId, principalId);
const memberAct: MemberAct = { ...identity, kind: "arrival", actId: "act-1", sessionRef: "session-private", at };
const allocationPolicy = {
  realization: "aws-ec2/aws-ec2", composition_package: packageName, composition_version_policy: "hold",
  anchor: { project: "origin", branch: "main" }, span_ceiling_seconds: 7200,
  recovery_grade: "disk-only", rest_horizon_seconds: 900, dormancy_retention_seconds: 86400, cognition_bindings: [],
};
const entitlementPath = "/organizations/customer-1/dev-environment/entitlement?component_name=machine";
const entitlement = {
  organization_id: organizationId, component_name: "machine", revision_witness: "rev-2", standing: "offered",
  policy: allocationPolicy,
};
const entitlementRead = {
  method: "GET", path: entitlementPath,
  response: success({ ...entitlement, members: [{
    principal_kind: "member", principal_id: principalId, standing: "approved",
    configuration: { cognition_standing: "provided", worktopic_ref: "PX-42" },
  }] }),
};
const input: OpenAndDispatchInput = {
  reservationKey: reservationKey(key, 1), continuationOf: null, recoveryGrade: "resumable",
  composition: {
    releaseId: packageName + ":v1", definitionPath: "t3-code", snapshotDigest: "a".repeat(64),
    snapshotLocator: "https://artifacts.invalid/package.tar", closureIdentity: "closure",
  },
  inputAssignment: { machine_key: key, rest_horizon_seconds: 900 },
  confidentialInputNames: [CONFIDENTIAL_INPUT_COGNITION],
};

function portsFor(url: string) {
  return createPlatformPorts(platformConfig({
    CUSTODIAN_PLATFORM_URL: url, CUSTODIAN_PLATFORM_API_SECRET: "operator-test",
    CUSTODIAN_ORGANIZATION_ID: organizationId, CUSTODIAN_OFFERING_COMPONENT: "machine",
    CUSTODIAN_ANCHOR_PROJECT: "origin", CUSTODIAN_ANCHOR_PROJECT_ID: projectId,
    CUSTODIAN_COMPOSITION_PACKAGE: packageName, CUSTODIAN_WITNESS_HORIZON_SECONDS: "90",
  }));
}

function conduction(id: string, status: string, extra: object = {}) {
  return {
    conduction_id: id, machine_reservation: scopedReservation, run_status: status,
    allocation_state: { effective: true, provisioned: status !== "opened" }, demands: [], ...extra,
  };
}

function read(selector: object, data?: unknown) {
  return {
    method: "POST", path: "/tasks/conduction-read", body: { organization_id: organizationId, ...selector },
    response: success(data),
  };
}

function demand(id: string, requestId: string, kind: string, evidence: object = {}) {
  return {
    method: "POST", path: "/tasks/conduction-demand",
    body: { organization_id: organizationId, conduction_id: id, request_id: requestId, kind, ...evidence },
    response: success({ id: "demand-" + requestId, request_id: requestId, kind, created_at: at }),
  };
}

test("opens one conduction with exact allocation, published pin and witnessed act coordinates", async t => {
  const opening = {
    method: "POST", path: "/tasks/conduction-open",
    body: {
      request_id: "act-1", organization_id: "customer-1",
      machine: { offering_component: "machine", holder_principal: "member-1", worktopic_ref: "PX-42" },
      anchor: { project: "origin", branch: "main" },
      composition: { reference: "composition-package-t3-code:v1", digest: "a".repeat(64) },
      provider_relationship: "machine", allocation_evidence: { revision_witness: "rev-2" },
      summoning_act: { actor_principal: "member-1", kind: "arrival", observed_instant: at },
      input_document: { machine_key: key, rest_horizon_seconds: 900 },
      lifecycle: { span_ceiling_seconds: 7200, recovery_grade: "disk-only" },
    },
    response: success({ conduction_id: "span-1", machine_reservation: scopedReservation, disposition: "opened" }),
  };
  const origin = await fakePlatform(t, [
    entitlementRead, opening, read({ conduction_id: "span-1" }, conduction("span-1", "opened")),
    { ...opening, response: success({
      conduction_id: "span-1", machine_reservation: scopedReservation, disposition: "conduction-exists",
    }) },
    read({ conduction_id: "span-1" }, conduction("span-1", "running")),
  ]);
  const ports = portsFor(origin);
  const [allocation] = await ports.entitlement.approvedAllocations();
  const span = await ports.tasks.openAndDispatch(input, { allocation, act: memberAct });
  assert.deepEqual(span, {
    taskId: "span-1", reservationKey: input.reservationKey, spanIndex: 1, state: "reserved",
    composition: input.composition, terminalClass: null, horizonRemainingSeconds: null, executingSince: null,
  });
  const existing = await ports.tasks.openAndDispatch(input, { allocation, act: memberAct });
  assert.equal(existing.state, "executing");
  assert.equal(existing.composition, null);
  await assert.rejects(ports.tasks.openAndDispatch({
    ...input, inputAssignment: { [CONFIDENTIAL_INPUT_COGNITION]: "must-not-leave-process" },
  }, { allocation, act: memberAct }), { name: "PortRefusal", kind: "input-refused" });
});

test("reads material-free custody by reservation and follows the recorded predecessor", async t => {
  const created = { id: "resume-last", request_id: "start-1", kind: "resume", created_at: at };
  const origin = await fakePlatform(t, [
    read({ machine_reservation: scopedReservation }, conduction("span-2", "running", {
      continuation_of: "span-1", environment_status: { started_at: "2026-12-01T08:30:00Z" },
      demands: [{ ...created, settled_at: "2026-12-01T09:01:00Z", settlement: "running" }],
    })),
    read({ conduction_id: "span-1" }, conduction("span-1", "cancelled")),
    { ...read({ machine_reservation: scopedReservation }), status: 400, response: rejection("conduction-absent") },
    { ...read({ machine_reservation: scopedReservation }), status: 400, response: rejection("provided-path-absent") },
  ]);
  const { tasks } = portsFor(origin);
  const spans = await tasks.listSpans(key, identity);
  assert.deepEqual(spans.map(({ taskId, state, terminalClass, spanIndex, executingSince }) =>
    ({ taskId, state, terminalClass, spanIndex, executingSince })), [
    { taskId: "span-1", state: "terminal", terminalClass: "cancelled", spanIndex: 1, executingSince: null },
    { taskId: "span-2", state: "executing", terminalClass: null, spanIndex: 2, executingSince: "2026-12-01T09:01:00Z" },
  ]);
  assert.ok(spans.every(span => span.composition === null && span.horizonRemainingSeconds === null));
  assert.deepEqual(await tasks.listSpans(key, identity), []);
  await assert.rejects(tasks.listSpans(key, identity), { name: "PortRefusal", kind: "provided-path-absent" });
});

test("records pause, witnessed resume and named cancellation through conduction demands", async t => {
  const priorResume = {
    id: "resume-last", request_id: "last-wake", kind: "resume", created_at: at, settled_at: at, settlement: "running",
  };
  const startAct: MemberAct = { ...memberAct, kind: "start", actId: "start-1" };
  const resume = demand("span-2", "start-1", "resume", {
    summoning_act: { actor_principal: "member-1", kind: "start", observed_instant: at },
  });
  const paused = read({ conduction_id: "span-2" }, conduction("span-2", "paused"));
  const origin = await fakePlatform(t, [
    read({ conduction_id: "span-2" }, conduction("span-2", "running", { demands: [priorResume] })),
    demand("span-2", "5ecdaf105f232f3157ae10ccdd3abea410eecd27142627f0d824197a74b70813", "pause"),
    paused, resume, paused, resume,
    paused, demand("span-2", "retire-1", "cancel", { conclusion: { cause: "member-retire", evidence_reference: "retire-1" } }),
    paused, demand("span-2", "upgrade-1", "cancel", { conclusion: { cause: "span-upgrade", evidence_reference: "upgrade-1" } }),
    paused, { ...resume, status: 400, response: rejection("kind-inadmissible-in-state") },
    paused,
  ]);
  const { tasks } = portsFor(origin);
  await tasks.suspend("span-2", "rest-election");
  await tasks.resume("span-2", startAct);
  await tasks.renewAndResume("span-2", { kind: DEMAND_KIND_MEMBER_ACT, coordinate: "start-1" }, 7200, startAct);
  await tasks.retire("span-2", "member-act", { ...memberAct, actId: "retire-1", kind: "retire" });
  await tasks.retire("span-2", "upgrade", { ...memberAct, actId: "upgrade-1", kind: "upgrade" });
  await assert.rejects(tasks.resume("span-2", startAct), {
    name: "PortRefusal", kind: "kind-inadmissible-in-state", retryable: false,
  });
  await assert.rejects(tasks.resume("span-2"), { name: "PortRefusal", kind: "evidence-absent" });
  await assert.rejects(tasks.resume("span-2", { ...startAct, principalId: "somebody-else" }), {
    name: "PortRefusal", kind: "conduction-coordinate-mismatch",
  });
});

test("cancels on a recorded allocation withdrawal with a stable evidence reference", async t => {
  const evidenceReference = '{"organization_id":"customer-1","component_name":"machine","principal_id":"member-1",' +
    '"revision_witness":"rev-1","observed_at":"2026-12-01T09:00:00Z"}';
  const origin = await fakePlatform(t, [
    read({ conduction_id: "span-2" }, conduction("span-2", "paused")),
    { method: "GET", path: entitlementPath, response: success({ ...entitlement, members: [{
      principal_kind: "member", principal_id: principalId, standing: "revoked",
      allocation_observation: { revision_witness: "rev-1", observed_at: at },
    }] }) },
    demand("span-2", "38bd8023b33b1b2e197347051209587cc0276d662dededb1309b6da764373b9d", "cancel", {
      conclusion: { cause: "allocation-withdrawn", evidence_reference: evidenceReference },
    }),
  ]);
  await portsFor(origin).tasks.retire("span-2", "entitlement-withdrawn");
});

test("missing QA surfaces refuse by name without sending requests or fake acknowledgements", async t => {
  const ports = portsFor(await fakePlatform(t, []));
  const calls: [Promise<unknown>, string][] = [
    [ports.acts.pending(), "member-act-surface-absent"],
    [ports.acts.acknowledge("act-1", { kind: "served" }), "member-act-surface-absent"],
    [ports.runAddresses.laneAddress("span-1"), "run-address-surface-absent"],
    [ports.custody.retireSignals(identity), "custody-withdrawal-surface-absent"],
    [ports.pairing.deliver("session-private", "link-private"), "pairing-delivery-surface-absent"],
  ];
  for (const [call, kind] of calls) await assert.rejects(call, { name: "PortRefusal", kind, retryable: false });
  await assert.rejects(ports.presence.publish({
    machineName: "machine", machineKey: key, standing: "running", brokerAddress: "address",
    pairingStanding: "none", wakingProgress: null,
  }), { name: "PortRefusal", kind: "presence-surface-absent" });
  await assert.rejects(ports.usage.attest({
    organizationId, projectId, provider: { specification: "provided_cognition", provider: "xai" },
    modelGroup: null, modelIdentity: null, machineTaskSpan: "span-1", memberPrincipalId: principalId,
    instanceId: "instance", witness: "ade-resident-supervisor", observedAt: at, watermark: 1,
    factors: { requests: 1, tokens: null },
  }), { name: "PortRefusal", kind: "attestation-surface-absent" });
});

test("acknowledges a named lifecycle refusal without replaying the refused operation", async () => {
  const arrival = act("arrival");
  const view = world({ acts: [arrival] });
  const { ports, acknowledgements } = fakes(view);
  let attempts = 0;
  ports.tasks.openAndDispatch = async () => {
    attempts++;
    throw new PortRefusal("allocation-absent");
  };
  await converge(ports, view);
  await converge(ports, view);
  assert.equal(attempts, 1);
  assert.deepEqual(acknowledgements, [{ actId: arrival.actId, outcome: { kind: "refused", name: "allocation-absent" } }]);
});

test("distinguishes an unrepeatable read refusal from a retryable tick fault", async () => {
  const { ports } = fakes(world());
  const reports: string[] = [];
  ports.acts.pending = async () => { throw new PortRefusal("member-act-surface-absent"); };
  await assert.rejects(runCustodian(ports, { report: event => reports.push(event) }), {
    kind: "member-act-surface-absent",
  });
  assert.equal(reports.length, 0);
  const controller = new AbortController();
  ports.acts.pending = async () => { throw new PortTransportFault(503); };
  await runCustodian(ports, {
    signal: controller.signal,
    report(event) { reports.push(event); controller.abort(); },
  });
  assert.deepEqual(reports, ["custodian-tick-retry"]);
});
