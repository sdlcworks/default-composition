import * as github from "@pulumi/github";
import * as pulumi from "@pulumi/pulumi";
import { OrganizationIntegration } from "@sdlcworks/components";
import { z } from "zod";
import declaration, { githubNumericIdentity, readGitHubApi, type GitHubWorld } from "../../providers/github/index.ts";

import {
  memberEvidenceShape,
  previewEvidence,
  readMemberEvidence,
  repositoryPermission,
} from "../../providers/github/member-standing.ts";

const floorMode = z.literal("nonexclusive-floor").optional();

const repositoryGrantSchema = z.object({
  name: z.string().min(1),
  permission: repositoryPermission,
  mode: floorMode,
});

const repositoryGrantsSchema = z.array(repositoryGrantSchema)
  .superRefine((repositories, context) => {
    const seen = new Set<string>();
    repositories.forEach((repository, index) => {
      if (seen.has(repository.name)) {
        context.addIssue({
          code: "custom",
          message: "repository names must be unique within a member allocation",
          path: [index, "name"],
        });
      }
      seen.add(repository.name);
    });
  })
  .default([])
  .optional();

const memberAllocationSchema = z.object({
  username: z.string().min(1),
  role: z.enum(["member", "admin"]).default("member"),
  repositories: repositoryGrantsSchema,
  mode: floorMode,
});

const organizationLogin = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/i);
const organizationIdentity = z.object({
  login: organizationLogin,
  id: githubNumericIdentity,
});

const configurationSchema = z.strictObject({
  organizationLogin: z.string().min(1),
  billingEmail: z.email().optional(),
  displayName: z.string().min(1).optional(),
}).refine(config => (config.billingEmail === undefined) === (config.displayName === undefined), {
  message: "billingEmail and displayName must be declared together",
}).meta({
  oneOf: [
    { required: ["billingEmail", "displayName"] },
    { not: { anyOf: [{ required: ["billingEmail"] }, { required: ["displayName"] }] } },
  ],
});

const integration = new OrganizationIntegration({
  metadata: {
    category: "code-host",
    external_container: "organization",
    member_allocation: "invitation-backed-membership",
  },
  configurationSchema,
  memberAllocationSchema,
  outputSchema: z.object({
    externalOrganizationLogin: z.string(),
    externalOrganizationId: z.string(),
    externalPrincipalLogin: z.string().nullable(),
    externalMembershipId: z.string().nullable(),
    ...memberEvidenceShape,
  }),
});

function requiredGitHubInput(value: pulumi.Input<string | undefined>, reason: string): string | pulumi.Output<string> {
  const requireValue = (resolved: string | undefined) => {
    if (!resolved) throw new Error(reason);
    return resolved;
  };
  return typeof value === "string" ? requireValue(value) : pulumi.output(value).apply(requireValue);
}

function githubProvider(
  name: string,
  organizationLogin: pulumi.Input<string>,
  world: GitHubWorld,
) {
  return new github.Provider(name, {
    token: pulumi.secret(world.GH_TOKEN),
    owner: organizationLogin,
    baseUrl: world.GITHUB_BASE_URL,
  });
}

integration.implement(
  declaration,
  {
    stateSchema: z.object({
      organizationLogin: z.string(),
      organizationSettingsId: z.string(),
    }),
    resolveWorldCoordinate: async ({ configuration, provider }) => {
      const login = organizationLogin.safeParse(configuration.organizationLogin);
      if (!login.success) return { refusal: "target-refused" };
      try {
        const response = await readGitHubApi(provider, `orgs/${login.data}`);
        if (!response.ok) {
          if ([400, 401, 403, 404].includes(response.status) &&
              !response.headers.has("retry-after") &&
              response.headers.get("x-ratelimit-remaining") !== "0") {
            return { refusal: "target-refused" };
          }
          return { refusal: "target-unavailable" };
        }
        const identity = organizationIdentity.safeParse(await response.json());
        if (!identity.success) return { refusal: "target-unavailable" };
        if (identity.data.login.toLowerCase() !== login.data.toLowerCase()) {
          return { refusal: "target-refused" };
        }
        return {
          service: provider.GITHUB_BASE_URL,
          container_kind: "organization",
          container_id: String(identity.data.id),
        };
      } catch {
        return { refusal: "target-unavailable" };
      }
    },
    provision: async ({ $, configuration, state, provider, memberAllocations }) => {
      if (configuration.billingEmail === undefined || configuration.displayName === undefined ||
          Object.values(memberAllocations ?? {}).some(allocation => {
            const member = allocation as z.infer<typeof memberAllocationSchema>;
            return member.mode !== undefined || member.repositories?.some(repo => repo.mode !== undefined);
          })) throw new Error("github-observation-context-required");
      const billingEmail = requiredGitHubInput(configuration.billingEmail, "github-settings-configuration-incomplete");
      const displayName = requiredGitHubInput(configuration.displayName, "github-settings-configuration-incomplete");
      const owner = pulumi.output(configuration.organizationLogin);
      const githubWorld = githubProvider($`provider`, owner, provider);
      const settings = new github.OrganizationSettings(
        $`organization-settings`,
        {
          billingEmail,
          name: displayName,
        },
        { provider: githubWorld },
      );
      state.organizationLogin = owner;
      state.organizationSettingsId = settings.id;
      return {
        externalOrganizationLogin: owner,
        externalOrganizationId: settings.id,
        externalPrincipalLogin: pulumi.output(null),
        externalMembershipId: pulumi.output(null),
      };
    },
    allocateMember: async ({ $, allocation, state, provider }) => {
      const admitted = allocation as unknown as z.infer<typeof memberAllocationSchema>;
      if (admitted.mode !== undefined || admitted.repositories?.some(repo => repo.mode !== undefined))
        throw new Error("github-observation-context-required");
      const githubWorld = githubProvider($`provider`, state.organizationLogin, provider);
      const membership = new github.Membership(
        $`member`,
        { username: admitted.username, role: admitted.role },
        { provider: githubWorld },
      );
      const grants = (admitted.repositories ?? []).map(repository => {
        const resource = new github.RepositoryCollaborator(
          $`repository-${repository.name}`,
          {
            repository: repository.name,
            username: admitted.username,
            permission: repository.permission,
          },
          {
            provider: githubWorld,
            dependsOn: membership,
          },
        );
        return {
          repository: repository.name,
          requestedPermission: repository.permission,
          grantResourceId: resource.id,
        };
      });
      const evidence = pulumi.all([state.organizationLogin, membership.id, grants])
        .apply(async ([owner, , resolvedGrants]) => pulumi.runtime.isDryRun()
          ? previewEvidence(admitted.role, resolvedGrants)
          : readMemberEvidence(provider, owner, admitted.username, admitted.role, resolvedGrants));
      return {
        externalOrganizationLogin: pulumi.output(state.organizationLogin),
        externalOrganizationId: pulumi.output(state.organizationSettingsId),
        externalPrincipalLogin: pulumi.output(admitted.username),
        externalMembershipId: membership.id,
        organizationMembership: evidence.apply(value => value.organizationMembership),
        repositoryStandings: evidence.apply(value => value.repositoryStandings),
        convergenceStanding: evidence.apply(value => value.convergenceStanding),
        convergenceReason: evidence.apply(value => value.convergenceReason),
      };
    },
  },
  [
    "organization-membership-invitations",
    "organization-settings",
    "repository-collaborator-administration",
  ] as const,
);

export default integration;
