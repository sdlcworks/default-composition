// sdlc:claim node:dev-machine-custodian
import assert from "node:assert/strict";
import { test } from "node:test";
import { PlatformHttp } from "../src/adapters/platform-http.ts";
import { platformComposition, platformEntitlement } from "../src/adapters/platform-readback.ts";
import { PortRefusal, PortTransportFault } from "../src/ports.ts";
import { fakePlatform, publishedComposition, rejection, success } from "./platform-server.ts";

const scope = {
  organizationId: "customer-1", componentName: "dev machine", projectName: "origin", projectId: "project-id",
  witnessHorizonSeconds: 90,
};
const entitlementPath = "/organizations/customer-1/dev-environment/entitlement?component_name=dev+machine";
const policy = {
  realization: "aws-ec2/aws-ec2", composition_package: "composition-package-t3-code",
  composition_version_policy: "current", anchor: { project: "origin", branch: "main" },
  span_ceiling_seconds: 7200, recovery_grade: "disk-only", rest_horizon_seconds: 900,
  dormancy_retention_seconds: 86400, cognition_bindings: [],
};
const entitlement = {
  organization_id: "customer-1", component_name: "dev machine", revision_witness: "revision-2",
  standing: "offered", policy,
  members: [
    { principal_id: "approved", principal_kind: "member", standing: "approved", configuration: {
      cognition_standing: "provided", worktopic_ref: "PX-42",
    } },
    { principal_id: "requested", principal_kind: "member", standing: "requested" },
    { principal_id: "revoked", principal_kind: "member", standing: "revoked", allocation_observation: {
      revision_witness: "revision-1", observed_at: "2026-12-01T10:09:08Z",
    } },
  ],
};
const entitlementRead = { method: "GET", path: entitlementPath, response: success(entitlement) };

test("seats approved allocations and observed withdrawals from the operator entitlement read", async t => {
  const origin = await fakePlatform(t, [entitlementRead, entitlementRead, entitlementRead]);
  const { reader, withdrawalEvidence } = platformEntitlement(new PlatformHttp(origin, "operator-test"), scope);
  const [approved] = await reader.approvedAllocations();
  assert.equal(approved.principalId, "approved");
  assert.equal(approved.projectId, "project-id");
  assert.equal(approved.branchName, "main");
  assert.equal(approved.allocationId, "machine:customer-1:approved:PX-42");
  assert.equal(approved.offering.revisionWitness, "revision-2");
  assert.deepEqual(approved.configuration.power_policy, {
    span_ceiling_seconds: 7200, rest_horizon_seconds: 900, dormancy_retention_seconds: 86400, witness_horizon_seconds: 90,
  });
  assert.deepEqual(await reader.withdrawnPrincipals(), ["revoked"]);
  assert.deepEqual(JSON.parse(await withdrawalEvidence("revoked")), {
    organization_id: "customer-1", component_name: "dev machine", principal_id: "revoked",
    revision_witness: "revision-1", observed_at: "2026-12-01T10:09:08Z",
  });
});

test("maps named domain and identity refusals once and classifies actual transport faults as retryable", async t => {
  const request = { method: "GET", path: entitlementPath };
  const origin = await fakePlatform(t, [
    { ...request, status: 503, response: rejection("operator-service-undesignated") },
    { ...request, status: 403, response: rejection("identity_untrusted") },
    { ...request, status: 503, response: rejection("platform_unavailable") },
    { ...request, disconnect: true },
    entitlementRead,
  ]);
  const { reader } = platformEntitlement(new PlatformHttp(origin, "operator-test"), scope);
  await assert.rejects(reader.approvedAllocations(), { name: "PortRefusal", kind: "operator-service-undesignated", retryable: false });
  await assert.rejects(reader.approvedAllocations(), { name: "PortRefusal", kind: "identity_untrusted", retryable: false });
  await assert.rejects(reader.approvedAllocations(), { name: "PortTransportFault", status: 503, retryable: true });
  await assert.rejects(reader.approvedAllocations(), PortTransportFault);
  assert.equal((await reader.approvedAllocations()).length, 1);
});

test("refuses an unseated anchor and an approved entry without allocation evidence", async t => {
  const { anchor, ...unseated } = policy;
  const origin = await fakePlatform(t, [
    { ...entitlementRead, response: success({ ...entitlement, policy: unseated }) },
    { ...entitlementRead, response: success({ ...entitlement, members: [{
      principal_kind: "member", principal_id: "approved", standing: "approved",
    }] }) },
  ]);
  const { reader } = platformEntitlement(new PlatformHttp(origin, "operator-test"), scope);
  await assert.rejects(reader.approvedAllocations(), { name: "PortRefusal", kind: "anchor-underivable" });
  await assert.rejects(reader.approvedAllocations(), { name: "PortRefusal", kind: "entitlement-allocation-incomplete" });
});

test("resolves a designation and verifies its TAR meaning without forwarding the operator project secret", async t => {
  const { designated, seen } = await publishedComposition(t);
  const { package: packageName, composition: { uri, archive_sha256: digest } } = designated;
  const path = "/releases/composition-package-t3-code/designation";
  const origin = await fakePlatform(t, [
    { method: "GET", path, response: success(designated) },
    { method: "GET", path, response: success(designated) },
    { method: "GET", path, response: success({
      ...designated, composition: { ...designated.composition, archive_sha256: "0".repeat(64) },
    }) },
    { method: "GET", path, status: 400, response: rejection("undesignated") },
  ]);
  const source = platformComposition(new PlatformHttp(origin, "operator-test"), packageName);
  const release = {
    releaseId: "composition-package-t3-code:release-1", snapshotDigest: digest, snapshotLocator: uri,
    definitionPath: "t3-code", closureIdentity: "closure-1",
  };
  assert.deepEqual(await source.current(), release);
  assert.deepEqual(await source.current(), release);
  await assert.rejects(source.current(), { name: "PortRefusal", kind: "composition-unresolvable" });
  await assert.rejects(source.current(), (error: unknown) => error instanceof PortRefusal && error.kind === "undesignated");
  assert.deepEqual(seen, [["GET", "/artifact.tar", undefined, undefined], ["GET", "/artifact.tar", undefined, undefined]]);
});

test("reads the effective admission set with its allocation revision", async t => {
  const origin = await fakePlatform(t, [{
    ...entitlementRead,
    response: success({ ...entitlement, members: [
      { ...entitlement.members[0], admitted_principal_ids: ["approved", "co-worker"] },
      ...entitlement.members.slice(1),
    ] }),
  }]);
  const { reader } = platformEntitlement(new PlatformHttp(origin, "operator-test"), scope);
  const [allocation] = await reader.approvedAllocations();
  assert.deepEqual(allocation.admittedPrincipalIds, ["approved", "co-worker"]);
});
