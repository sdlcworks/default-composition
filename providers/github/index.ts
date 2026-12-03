import { defineProvider } from "@sdlcworks/components";
import type { ProviderCapabilityMap } from "@sdlcworks/providers";
import { z } from "zod";

export const GITHUB_API_BASE_URL = "https://api.github.com/";
export const GITHUB_RELEASE_ORIGIN_REFUSAL = "github-release-publish-origin-unsupported";
const GITHUB_ENTERPRISE_API_PATH = "api/v3/";
const ADMIN_ORG_SCOPE = "admin:org";
const REPOSITORY_SCOPE = "repo";

function normalizeBaseUrl(origin: string): string {
  return new URL(
    GITHUB_ENTERPRISE_API_PATH,
    `${origin.replace(/\/+$/, "")}/`,
  ).toString();
}

const schema = z.object({
  GH_TOKEN: z.string().min(1),
  GITHUB_BASE_URL: z.url()
    .refine((value) => {
      const url = new URL(value);
      return (url.protocol === "https:" || url.protocol === "http:") &&
        url.username === "" && url.password === "" &&
        url.pathname === "/" && !url.href.includes("?") && !url.href.includes("#");
    }, { message: "GitHub base URL must be an origin" })
    .optional(),
}).passthrough();
type GithubMaterial = z.infer<typeof schema> & {
  GITHUB_BASE_URL: string;
};
export type GithubWorld = GithubMaterial & {
  GITHUB_TOKEN_SCOPES: string[];
};
export type GitHubWorld = GithubWorld;

export async function readGitHubApi(world: GithubMaterial, path: string): Promise<Response> {
  return fetch(new URL(path, world.GITHUB_BASE_URL), {
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${world.GH_TOKEN}`,
      "user-agent": "sdlcworks",
      "x-github-api-version": "2022-11-28",
    },
  });
}

function probeUser(world: GithubMaterial): Promise<Response> {
  return readGitHubApi(world, "user");
}

async function validateRequiredScope(
  world: GithubWorld,
  requiredScope: string,
  missingScopeReason: string,
) {
  let response: Response;
  try {
    response = await probeUser(world);
  } catch {
    return { outcome: "unable-to-answer" as const, detail: "github-user-probe-unreachable" };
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
  return scopes.includes(requiredScope)
    ? { outcome: "satisfied" as const }
    : { outcome: "refused" as const, reason: missingScopeReason };
}

export const githubNumericIdentity = z.number().int().positive();
const userIdentity = z.object({ id: githubNumericIdentity });

async function inspectToken(world: GithubMaterial): Promise<
  | { outcome: "satisfied"; scopes: string[]; userId: string }
  | { outcome: "refused"; reason: string }
  | { outcome: "unable-to-answer"; detail: string }
> {
  let response: Response;
  try {
    response = await probeUser(world);
  } catch {
    return {
      outcome: "unable-to-answer",
      detail: "github-user-probe-unreachable",
    };
  }
  if (!response.ok) {
    return {
      outcome: "refused",
      reason: `github-token-verify-${response.status}`,
    };
  }
  const identity = userIdentity.safeParse(await response.json().catch(() => undefined));
  if (!identity.success) {
    return { outcome: "refused", reason: "github-user-identity-invalid" };
  }
  return {
    outcome: "satisfied",
    userId: String(identity.data.id),
    scopes: (response.headers.get("x-oauth-scopes") ?? "")
      .split(",")
      .map((scope) => scope.trim())
      .filter((scope) => scope.length > 0),
  };
}

const capabilities = {
  "release-publish": {
    description: "Publishes release artifacts to GitHub Releases.",
    validate: async ({ world }: { world: GithubWorld }) => {
      if (world.GITHUB_BASE_URL !== GITHUB_API_BASE_URL) {
        return { outcome: "refused", reason: GITHUB_RELEASE_ORIGIN_REFUSAL };
      }
      let response: Response;
      try {
        response = await probeUser(world);
      } catch {
        return { outcome: "unable-to-answer", detail: "github-user-probe-unreachable" };
      }
      return response.ok
        ? { outcome: "satisfied" }
        : { outcome: "refused", reason: `github-token-verify-${response.status}` };
    },
  },
  "organization-settings": {
    description: "Manage the declared settings of a GitHub organization",
    validate: ({ world }: { world: GithubWorld }) =>
      validateRequiredScope(
        world,
        ADMIN_ORG_SCOPE,
        "github-admin-org-scope-required",
      ),
  },
  "organization-membership-invitations": {
    description: "Invite, administer, and remove GitHub organization members",
    validate: ({ world }: { world: GithubWorld }) =>
      validateRequiredScope(
        world,
        ADMIN_ORG_SCOPE,
        "github-admin-org-scope-required",
      ),
  },
  "repository-collaborator-administration": {
    description:
      "Grant, observe, adjust, and withdraw per-repository collaborator standing",
    validate: ({ world }: { world: GithubWorld }) =>
      validateRequiredScope(
        world,
        REPOSITORY_SCOPE,
        "github-repo-scope-required",
      ),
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
      GITHUB_BASE_URL: {
        description: "Optional origin of a GitHub Enterprise Server instance.",
        required: false,
        confidential: false,
      },
    },
  },
  initialize: async (material) => {
    const world = {
      ...material,
      GITHUB_BASE_URL: material.GITHUB_BASE_URL === undefined
        ? GITHUB_API_BASE_URL
        : normalizeBaseUrl(material.GITHUB_BASE_URL),
    };
    const inspection = await inspectToken(world);
    if (inspection.outcome !== "satisfied") {
      return {
        outcome: "refused",
        reason: inspection.outcome === "refused" ? inspection.reason : inspection.detail,
      };
    }
    return {
      outcome: "initialized",
      bindingAuthority: {
        service: world.GITHUB_BASE_URL,
        subjectKind: "user",
        subjectId: inspection.userId,
      },
      world: {
        ...world,
        GITHUB_TOKEN_SCOPES: inspection.scopes,
      },
    };
  },
  capabilities,
});
