import { z } from "zod";
import type { GitHubWorld } from "./index.ts";

const unavailableSchema = z.object({ kind: z.literal("unavailable"), reason: z.string() });
const membershipRole = z.enum(["member", "admin"]);
export const repositoryPermission = z.enum(["pull", "triage", "push", "maintain", "admin"]);
const basePermission = z.enum(["read", "write", "admin"]);
const membershipObservation = z.discriminatedUnion("kind", [
  unavailableSchema,
  z.object({ kind: z.literal("pending") }),
  z.object({ kind: z.literal("active"), role: membershipRole }),
]);
const invitationObservation = z.discriminatedUnion("kind", [
  unavailableSchema,
  z.object({ kind: z.literal("open"), id: z.number().int().positive(), permissions: z.string().nullable() }),
  z.object({ kind: z.literal("no-open-invitation") }),
]);
const accessObservation = z.discriminatedUnion("kind", [
  unavailableSchema,
  z.object({ kind: z.literal("effective"), roleName: z.string(), basePermission }),
  z.object({ kind: z.literal("none") }),
]);
export const memberEvidenceShape = {
  organizationMembership: z.object({ requestedRole: membershipRole, observed: membershipObservation }).optional(),
  repositoryStandings: z.array(z.object({
    repository: z.string(),
    grantResourceId: z.string(),
    requestedPermission: repositoryPermission,
    invitation: invitationObservation,
    access: accessObservation,
  })).optional(),
  convergenceStanding: z.enum(["pending", "converged"]).optional(),
  convergenceReason: z.string().optional(),
};

type Membership = z.infer<typeof membershipObservation>;
type Invitation = z.infer<typeof invitationObservation>;
type Access = z.infer<typeof accessObservation>;
type Role = z.infer<typeof membershipRole>;
type Grant = { repository: string; grantResourceId: string; requestedPermission: z.infer<typeof repositoryPermission> };

const unavailable = (reason = "github-read-invalid") => ({ kind: "unavailable" as const, reason });
const login = z.object({ login: z.string().min(1) });
const sameLogin = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

function segment(value: string) {
  if (!value || value === "." || value === "..") throw new Error("Invalid GitHub coordinate");
  return encodeURIComponent(value);
}

function reader(world: GitHubWorld) {
  const deadline = performance.now() + 20_000;
  return async (path: string) => {
    const remaining = deadline - performance.now();
    if (remaining < 1) return unavailable("github-read-deadline");

    const signal = AbortSignal.timeout(Math.floor(Math.min(remaining, 5_000)));
    try {
      const url = new URL(path, world.GITHUB_BASE_URL);
      const response = await fetch(url, {
        redirect: "error",
        signal,
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${world.GH_TOKEN}`,
          "user-agent": "sdlcworks",
          "x-github-api-version": "2022-11-28",
        },
      });
      if (response.status !== 200) {
        void response.body?.cancel().catch(() => {});
        switch (response.status) {
          case 401: return unavailable("github-read-unauthorized");
          case 403: return unavailable("github-read-forbidden");
          case 404: return unavailable("github-read-not-found");
          case 429: return unavailable("github-read-rate-limited");
          default: return unavailable("github-read-incomplete");
        }
      }
      const body = response.body?.getReader();
      if (!body) return unavailable();
      const decoder = new TextDecoder("utf-8", { fatal: true });
      let size = 0;
      let json = "";
      const abort = () => { void body.cancel().catch(() => {}); };
      signal.addEventListener("abort", abort, { once: true });
      try {
        while (true) {
          signal.throwIfAborted();
          const chunk = await body.read();
          signal.throwIfAborted();
          if (chunk.done) break;
          size += chunk.value.byteLength;
          if (size > 2 * 1024 * 1024) return unavailable("github-read-incomplete");
          json += decoder.decode(chunk.value, { stream: true });
        }
        const data: unknown = JSON.parse(json + decoder.decode());
        return { kind: "received" as const, data, link: response.headers.get("link"), url };
      } finally {
        signal.removeEventListener("abort", abort);
        void body.cancel().catch(() => {});
      }
    } catch {
      return unavailable(signal.aborted ? "github-read-deadline" : "github-read-invalid");
    }
  };
}

const membershipPayload = z.object({
  organization: login,
  user: login,
  state: z.enum(["pending", "active"]),
  role: membershipRole.optional(),
});
const invitationPayload = z.object({
  invitee: login,
  id: z.number().int().positive(),
  permissions: z.string().nullish(),
});
const accessPayload = z.object({
  user: login.nullish(),
  permission: z.enum(["read", "write", "admin", "pull", "push", "none"]),
  role_name: z.string(),
});

function safeRole(value: string, token: string) {
  return value.length <= 100 && /^[a-zA-Z0-9][a-zA-Z0-9 _.-]*$/.test(value) && !value.includes(token);
}

function requestedGrade(value: string) {
  if (value === "read") return "pull";
  if (value === "write") return "push";
  return value;
}

function nextPage(link: string | null, request: URL, base: string, page: number): boolean | undefined {
  if (link === null) return false;
  let next = false;
  for (const entry of link.split(/,(?=\s*<)/)) {
    const parts = /^\s*<([^<>]+)>\s*;\s*rel="([a-z]+)"\s*$/.exec(entry);
    if (!parts) return undefined;
    if (parts[2] !== "next") continue;
    if (next) return undefined;
    try {
      const target = new URL(parts[1]!, request);
      const numericPrefix = new URL("repositories/", base).pathname;
      const numericPath = target.pathname.startsWith(numericPrefix)
        && /^[1-9]\d*\/invitations$/.test(target.pathname.slice(numericPrefix.length));
      const query = target.searchParams;
      let parameterCount = 0;
      query.forEach(() => { parameterCount += 1; });
      if (target.origin !== request.origin || target.username || target.password || target.hash
        || (target.pathname !== request.pathname && !numericPath)
        || parameterCount !== 2 || query.get("per_page") !== "100"
        || query.get("page") !== String(page + 1)) return undefined;
      next = true;
    } catch {
      return undefined;
    }
  }
  return next;
}

async function observeInvitations(
  read: ReturnType<typeof reader>, world: GitHubWorld, path: string, username: string,
): Promise<Invitation> {
  for (let page = 1; page <= 3; page++) {
    const result = await read(`${path}/invitations?per_page=100${page === 1 ? "" : `&page=${page}`}`);
    if (result.kind === "unavailable") return result;
    if (!Array.isArray(result.data)) return unavailable();
    let ambiguous = result.data.length > 100;
    for (const row of result.data.slice(0, 100)) {
      const parsed = invitationPayload.safeParse(row);
      if (!parsed.success) {
        ambiguous = true;
        continue;
      }
      const { invitee, id, permissions } = parsed.data;
      if (!sameLogin(invitee.login, username)) continue;
      if (permissions != null && !safeRole(permissions, world.GH_TOKEN)) {
        ambiguous = true;
        continue;
      }
      return { kind: "open", id, permissions: permissions ?? null };
    }
    const next = nextPage(result.link, result.url, world.GITHUB_BASE_URL, page);
    if (ambiguous || next === undefined) return unavailable();
    if (!next) return { kind: "no-open-invitation" };
  }
  return unavailable("github-read-incomplete");
}

function observeAccess(data: unknown, world: GitHubWorld, username: string): Access {
  const parsed = accessPayload.safeParse(data);
  if (!parsed.success) return unavailable();
  const { user, permission, role_name: roleName } = parsed.data;
  if (user && !sameLogin(user.login, username)) return unavailable();
  if (permission === "none") return roleName === "none" ? { kind: "none" } : unavailable();
  if (!safeRole(roleName, world.GH_TOKEN) || roleName.toLowerCase() === "none") return unavailable();
  const base = permission === "pull" ? "read" : permission === "push" ? "write" : permission;
  const grade = requestedGrade(roleName);
  if ((grade === "pull" || grade === "triage") && base !== "read"
    || (grade === "push" || grade === "maintain") && base !== "write"
    || grade === "admin" && base !== "admin") return unavailable();
  return { kind: "effective", roleName, basePermission: base };
}

export function previewEvidence(requestedRole: Role, grants: Grant[]) {
  const observed = unavailable("github-preview");
  return {
    organizationMembership: { requestedRole, observed },
    repositoryStandings: grants.map(grant => ({ ...grant, invitation: observed, access: observed })),
    convergenceStanding: "pending" as const,
    convergenceReason: "github-standing-unavailable",
  };
}

export async function readMemberEvidence(
  world: GitHubWorld, owner: string, username: string, requestedRole: Role, grants: Grant[],
) {
  const read = reader(world);
  let observed: Membership = unavailable();
  let coordinates: { owner: string; username: string } | undefined;
  try {
    coordinates = { owner: segment(owner), username: segment(username) };
  } catch {
    // Invalid coordinates provide no authenticated lookup.
  }
  if (coordinates) {
    const result = await read(`orgs/${coordinates.owner}/memberships/${coordinates.username}`);
    if (result.kind === "unavailable") {
      observed = result;
    } else {
      const parsed = membershipPayload.safeParse(result.data);
      if (parsed.success && sameLogin(parsed.data.organization.login, owner)
        && sameLogin(parsed.data.user.login, username)) {
        if (parsed.data.state === "pending") observed = { kind: "pending" };
        else if (parsed.data.role && !parsed.data.role.includes(world.GH_TOKEN)) {
          observed = { kind: "active", role: parsed.data.role };
        }
      }
    }
  }

  const repositoryStandings = [];
  for (const grant of grants) {
    let invitation: Invitation = unavailable();
    let access: Access = unavailable();
    let path: string | undefined;
    try {
      if (coordinates) path = `repos/${coordinates.owner}/${segment(grant.repository)}`;
    } catch {
      // Leave both observations unavailable for an invalid repository coordinate.
    }
    if (path && coordinates) {
      invitation = await observeInvitations(read, world, path, username);
      const result = await read(`${path}/collaborators/${coordinates.username}/permission`);
      access = result.kind === "received" ? observeAccess(result.data, world, username) : result;
    }
    repositoryStandings.push({ ...grant, invitation, access });
  }

  let convergenceReason: string | undefined;
  if (observed.kind === "unavailable" || repositoryStandings.some(
    ({ invitation, access }) => invitation.kind === "unavailable" || access.kind === "unavailable",
  )) {
    convergenceReason = "github-standing-unavailable";
  } else if (observed.kind === "pending" || repositoryStandings.some(
    ({ invitation }) => invitation.kind === "open",
  )) {
    convergenceReason = "github-invitation-pending";
  } else if (observed.role !== requestedRole || repositoryStandings.some(
    ({ requestedPermission, access }) => access.kind !== "effective"
      || requestedGrade(access.roleName) !== requestedPermission,
  )) {
    convergenceReason = "github-standing-differs";
  }
  return {
    organizationMembership: { requestedRole, observed },
    repositoryStandings,
    convergenceStanding: convergenceReason ? "pending" as const : "converged" as const,
    convergenceReason: convergenceReason ?? "github-standing-matches",
  };
}
