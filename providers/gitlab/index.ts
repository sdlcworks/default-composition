import { defineProvider } from "@sdlcworks/components";
import type { ProviderCapabilityMap } from "@sdlcworks/providers";
import { z } from "zod";

export const GITLAB_DEFAULT_BASE_URL = "https://gitlab.com/api/v4/";
const API_PATH = "api/v4/";
const API_SCOPE = "api";
const ACCEPT = "application/json";
const USER_AGENT = "sdlcworks";
const TOKEN_VERIFY_REFUSAL = "gitlab-token-verify";
const TOKEN_INTROSPECTION_REFUSAL = "gitlab-token-introspection";
const API_SCOPE_REFUSAL = "gitlab-api-scope-required";

function normalizeBaseUrl(origin: string): string {
  return new URL(API_PATH, `${origin.replace(/\/+$/, "")}/`).toString();
}

const schema = z.object({
  GITLAB_TOKEN: z.string().min(1),
  GITLAB_BASE_URL: z.url()
    .refine((value) => {
      const url = URL.parse(value);
      return url !== null && url.pathname === "/" && url.search === "" && url.hash === "";
    }, { message: "GitLab base URL must be an origin" })
    .transform(normalizeBaseUrl)
    .default(GITLAB_DEFAULT_BASE_URL),
}).passthrough();

type GitLabMaterial = z.infer<typeof schema>;
export type GitLabWorld = GitLabMaterial & {
  GITLAB_USER_ID: number;
  GITLAB_USERNAME: string;
  GITLAB_TOKEN_SCOPES: string[];
};

const userResponseSchema = z.object({
  id: z.number().int().positive(),
  username: z.string().min(1),
}).passthrough();

const tokenResponseSchema = z.object({
  scopes: z.array(z.string()),
}).passthrough();

export function request(world: GitLabMaterial, endpoint: string, options?: Pick<RequestInit, "signal" | "redirect">): Promise<Response> {
  return fetch(new URL(endpoint, world.GITLAB_BASE_URL), {
    ...options,
    headers: {
      accept: ACCEPT,
      authorization: `Bearer ${world.GITLAB_TOKEN}`,
      "user-agent": USER_AGENT,
    },
  });
}

type Attestation = {
  userId: number;
  username: string;
  scopes: string[];
};

async function inspectAdministration(world: GitLabMaterial): Promise<
  | { outcome: "satisfied"; attestation: Attestation }
  | { outcome: "refused"; reason: string }
  | { outcome: "unable-to-answer"; detail: string }
> {
  let attestedUser: z.infer<typeof userResponseSchema>;
  let userResponse: Response;
  try {
    userResponse = await request(world, "user");
  } catch {
    return { outcome: "unable-to-answer" as const, detail: "gitlab-user-probe-unreachable" };
  }
  if (!userResponse.ok) {
    return {
      outcome: "refused" as const,
      reason: `${TOKEN_VERIFY_REFUSAL}-${userResponse.status}`,
    };
  }
  try {
    attestedUser = userResponseSchema.parse(await userResponse.json());
  } catch {
    return { outcome: "unable-to-answer" as const, detail: "gitlab-user-probe-unreadable" };
  }

  let tokenResponse: Response;
  try {
    tokenResponse = await request(world, "personal_access_tokens/self");
  } catch {
    return {
      outcome: "unable-to-answer" as const,
      detail: "gitlab-token-introspection-unreachable",
    };
  }
  if (!tokenResponse.ok) {
    return {
      outcome: "refused" as const,
      reason: `${TOKEN_INTROSPECTION_REFUSAL}-${tokenResponse.status}`,
    };
  }

  let tokenTestimony: z.infer<typeof tokenResponseSchema>;
  try {
    tokenTestimony = tokenResponseSchema.parse(await tokenResponse.json());
  } catch {
    return {
      outcome: "unable-to-answer" as const,
      detail: "gitlab-token-introspection-unreadable",
    };
  }
  return tokenTestimony.scopes.includes(API_SCOPE)
    ? {
      outcome: "satisfied" as const,
      attestation: {
        userId: attestedUser.id,
        username: attestedUser.username,
        scopes: tokenTestimony.scopes,
      },
    }
    : { outcome: "refused" as const, reason: API_SCOPE_REFUSAL };
}

async function validateAdministration(world: GitLabWorld) {
  const result = await inspectAdministration(world);
  return result.outcome === "satisfied" ? { outcome: "satisfied" as const } : result;
}

const capabilities = {
  "group-membership-administration": {
    description: "Attach, observe, and detach principals in a GitLab group.",
    validate: ({ world }: { world: GitLabWorld }) => validateAdministration(world),
  },
  "project-access-administration": {
    description: "Raise principal access on projects within a GitLab group.",
    validate: ({ world }: { world: GitLabWorld }) => validateAdministration(world),
  },
} satisfies ProviderCapabilityMap<GitLabWorld>;

export default defineProvider<"gitlab", typeof schema, GitLabWorld, typeof capabilities>({
  label: "gitlab",
  credentialRequirement: {
    schema,
    elements: {
      GITLAB_TOKEN: {
        description: "GitLab personal access token with API scope.",
        required: true,
        confidential: true,
      },
      GITLAB_BASE_URL: {
        description: "Optional origin of a self-managed GitLab instance.",
        required: false,
        confidential: false,
      },
    },
  },
  initialize: async (material) => {
    const inspection = await inspectAdministration(material);
    if (inspection.outcome !== "satisfied") {
      return {
        outcome: "refused",
        reason: inspection.outcome === "refused" ? inspection.reason : inspection.detail,
      };
    }
    return {
      outcome: "initialized",
      world: {
        ...material,
        GITLAB_USER_ID: inspection.attestation.userId,
        GITLAB_USERNAME: inspection.attestation.username,
        GITLAB_TOKEN_SCOPES: inspection.attestation.scopes,
      },
    };
  },
  capabilities,
});
