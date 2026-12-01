// sdlc:claim node:dev-machine-custodian
import assert from "node:assert/strict";
import test from "node:test";
import defaultConfiguration from "./default-configuration.json" with { type: "json" };
import offering from "./index.ts";
import { offeringConfigurationSchema, parseMemberAllocation, resolveCognitionBindings } from "./schemas.ts";

const requiredConfiguration = {
  realization: "publisher/aws-ec2",
  composition_package: "composition-t3-code",
  span_ceiling_seconds: 7200,
  rest_horizon_seconds: 900,
  dormancy_retention_seconds: 86400,
};

test("publishes the T3 Code offering as a declaration-only organization integration", () => {
  assert.equal(offering.kind, "organization-integration");
  assert.deepEqual(offering.realizations, {});
  assert.equal(offering.opts.configurationSchema, offeringConfigurationSchema);
  assert.deepEqual(offeringConfigurationSchema.parse(defaultConfiguration), {
    ...requiredConfiguration,
    realization: "aws-ec2",
    composition_version_policy: "current",
    recovery_grade: "resumable",
    cognition_bindings: [],
  });
  assert.deepEqual(offering.opts.memberAllocationSchema.parse({}), { cognition_standing: "provided" });
  const { configuration, member_allocation: member } = offering.getPortableSchemas().schemas;
  assert.deepEqual(configuration.required, Object.keys(requiredConfiguration));
  assert.deepEqual(member.required, []);
});

test("defaults optional policy and refuses fields outside the launch contract", () => {
  assert.deepEqual(offeringConfigurationSchema.parse(requiredConfiguration), {
    ...requiredConfiguration, composition_version_policy: "current", recovery_grade: "resumable", cognition_bindings: [],
  });
  for (const extra of [
    { provider_binding: "compute" },
    { provider_relationship: "compute" },
    { request_offered: true },
    { recovery_grade: "restartable" },
    { span_ceiling_seconds: 1.5 },
    { anchor: { project: "founder" } },
  ]) {
    assert.equal(offeringConfigurationSchema.safeParse({ ...requiredConfiguration, ...extra }).success, false);
  }
  assert.equal(offering.opts.memberAllocationSchema.safeParse({ size: "large" }).success, false);
});

test("allows a member to narrow cognition and refuses names outside the offering", () => {
  const policy = offeringConfigurationSchema.parse({
    ...requiredConfiguration,
    cognition_bindings: [{ binding: "reasoning" }, { binding: "coding" }],
  });
  assert.deepEqual(parseMemberAllocation({ cognition_bindings: ["coding"], worktopic_ref: "PX-42" }, policy), {
    cognition_standing: "provided", cognition_bindings: ["coding"], worktopic_ref: "PX-42",
  });
  assert.throws(() => parseMemberAllocation({ cognition_bindings: ["unoffered"] }, policy),
    { message: "cognition-binding-outside-offering" });
});

test("defaults cognition groups to provider labels and drops dereferenced bindings", () => {
  const policy = offeringConfigurationSchema.parse({
    ...requiredConfiguration,
    cognition_bindings: [{ binding: "reasoning" }, { binding: "coding", group: "code" }, { binding: "removed" }],
  });
  assert.deepEqual(resolveCognitionBindings(policy, new Map([
    ["reasoning", "provider-a"], ["coding", "provider-b"],
  ])), [
    { binding: "reasoning", group: "provider-a" },
    { binding: "coding", group: "code" },
  ]);
});
