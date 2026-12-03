import { defineProvider } from "@sdlcworks/components";
import type { ProviderCapabilityMap } from "@sdlcworks/providers";
import { z } from "zod";

export const GITHUB_API_BASE_URL = "https://api.github.com/";
const GITHUB_AUTHORIZATION_URL = "https://github.com/login/oauth/authorize";
const GITHUB_TOKEN_URL = "https://github.com/login/oauth/access_token";
const ADMIN_ORG_SCOPE = "admin:org";
const REPOSITORY_SCOPE = "repo";
const CREDENTIAL_ACQUISITION_REFUSAL = "github-credential-acquisition-refused";

const schema = z.object({ GH_TOKEN: z.string().min(1) }).passthrough();
export type GithubWorld = z.infer<typeof schema>;
export type GitHubWorld = GithubWorld;

async function probeUser(world: GithubWorld): Promise<Response> {
  return fetch(new URL("user", GITHUB_API_BASE_URL), {
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${world.GH_TOKEN}`,
      "user-agent": "sdlcworks",
      "x-github-api-version": "2022-11-28",
    },
  });
}

async function validateOrganizationAdministration(world: GithubWorld) {
  let response: Response;
  try {
    response = await probeUser(world);
  } catch (error) {
    return { outcome: "unable-to-answer" as const, detail: String(error) };
  }
  if (!response.ok) {
    return {
      outcome: "refused" as const,
      reason: `github-token-verify-${response.status}`,
    };
  }
  const scopes = (response.headers.get("x-oauth-scopes") ?? "")
    .split(",")
    .map((scope) => scope.trim())
    .filter((scope) => scope.length > 0);
  return scopes.includes(ADMIN_ORG_SCOPE)
    ? { outcome: "satisfied" as const }
    : {
        outcome: "refused" as const,
        reason: "github-admin-org-scope-required",
      };
}

const capabilities = {
  "release-publish": {
    description: "Publishes release artifacts to GitHub Releases.",
    validate: async ({ world }: { world: GithubWorld }) => {
      let response: Response;
      try {
        response = await probeUser(world);
      } catch (error) {
        return { outcome: "unable-to-answer", detail: String(error) };
      }
      return response.ok
        ? { outcome: "satisfied" }
        : { outcome: "refused", reason: `github-token-verify-${response.status}` };
    },
  },
  "organization-settings": {
    description: "Manage the declared settings of a GitHub organization",
    validate: ({ world }: { world: GithubWorld }) =>
      validateOrganizationAdministration(world),
  },
  "organization-membership-invitations": {
    description: "Invite, administer, and remove GitHub organization members",
    validate: ({ world }: { world: GithubWorld }) =>
      validateOrganizationAdministration(world),
  },
} satisfies ProviderCapabilityMap<GithubWorld>;

export default defineProvider<"github", typeof schema, GithubWorld, typeof capabilities>({
  label: "github",
  credentialRequirement: {
    schema,
    elements: {
      GH_TOKEN: {
        description:
          "GitHub token; release publication needs repo access, organization stewardship needs admin:org scope.",
        required: true,
        confidential: true,
      },
    },
  },
  initialize: async (material) => {
    const parsed = schema.safeParse(material);
    if (!parsed.success) {
      return { outcome: "refused", reason: "credential-material-nonconforming" };
    }
    return { outcome: "initialized", world: parsed.data };
  },
  capabilities,
  acquisition: {
    method: "authorization-code",
    clientShape: "confidential",
    scopes: {
      "release-publish": [REPOSITORY_SCOPE],
      "organization-settings": [ADMIN_ORG_SCOPE],
      "organization-membership-invitations": [ADMIN_ORG_SCOPE],
    },
    constructAuthorizationAddress: (input) => {
      const url = new URL(GITHUB_AUTHORIZATION_URL);
      url.searchParams.set("client_id", input.clientId);
      url.searchParams.set("redirect_uri", input.redirectUri);
      url.searchParams.set("state", input.state);
      url.searchParams.set("code_challenge", input.codeChallenge);
      url.searchParams.set("code_challenge_method", "S256");
      url.searchParams.set("scope", input.scopes.join(" "));
      return { outcome: "constructed", authorizationAddress: url.toString() };
    },
    redeem: async (input) => {
      if (input.client.shape !== "confidential") {
        return { outcome: "refused", reason: CREDENTIAL_ACQUISITION_REFUSAL };
      }
      let response: Response;
      try {
        response = await fetch(GITHUB_TOKEN_URL, {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/x-www-form-urlencoded",
          },
          body: new URLSearchParams({
            client_id: input.client.clientId,
            client_secret: input.client.clientSecret,
            code: input.code,
            redirect_uri: input.redirectUri,
            code_verifier: input.codeVerifier,
          }),
        });
      } catch {
        return { outcome: "refused", reason: CREDENTIAL_ACQUISITION_REFUSAL };
      }
      if (!response.ok) {
        return { outcome: "refused", reason: CREDENTIAL_ACQUISITION_REFUSAL };
      }
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        return { outcome: "refused", reason: CREDENTIAL_ACQUISITION_REFUSAL };
      }
      if (
        typeof body !== "object"
        || body === null
        || "error" in body
        || !("access_token" in body)
        || typeof body.access_token !== "string"
        || body.access_token.trim().length === 0
      ) {
        return { outcome: "refused", reason: CREDENTIAL_ACQUISITION_REFUSAL };
      }
      return { outcome: "redeemed", material: { GH_TOKEN: body.access_token } };
    },
  },
});
