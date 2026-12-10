// sdlc:claim rel:providers=world-capability-account=env:deployment
import { expect, test } from "bun:test";
import { getPortableAccount } from "../../.js/node_modules/.bun/node_modules/@sdlcworks/providers";
import aws from "../../providers/aws";
import github from "../../providers/github";

test("projects github acquisition data while leaving aws hand-supplied", () => {
  expect(getPortableAccount(github).acquisition).toEqual({
    method: "authorization-code",
    client_shape: "confidential",
    scopes_by_capability: {
      "organization-membership-invitations": ["admin:org"],
      "organization-settings": ["admin:org"],
      "release-publish": ["repo"],
      "repository-collaborator-administration": ["repo"],
    },
  });
  expect(getPortableAccount(aws)).not.toHaveProperty("acquisition");
});
