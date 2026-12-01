import { platformRequest } from "./discovery.ts";
import { GrantEnded, PlatformUnavailable } from "./oauth.ts";

export async function resolvePrincipal(
  platformOrigin: string,
  accessToken: string,
  fetch = globalThis.fetch,
): Promise<{ principalId: string; activeOrganizationId: string | null }> {
  let response: Response;
  try {
    response = await platformRequest(fetch, platformOrigin + "/me", {
      headers: { authorization: `Bearer ${accessToken}` },
    });
  } catch {
    throw new PlatformUnavailable();
  }
  if (response.status === 401 || response.status === 403) throw new GrantEnded();
  if (response.status !== 200) throw new PlatformUnavailable();
  try {
    const { user, active_organization_id } = await response.json();
    if (typeof user?.id === "string" && user.id.trim()
      && (typeof active_organization_id === "string" || active_organization_id === null)) {
      return { principalId: user.id, activeOrganizationId: active_organization_id || null };
    }
  } catch {
    throw new PlatformUnavailable();
  }
  throw new PlatformUnavailable();
}
