import type { BrokerConfig } from "./config.ts";
import { PKCE_METHOD } from "./constants.ts";
import { discover, platformRequest, type Discovered } from "./discovery.ts";
import { ensureClient, fileClientStore, type ClientRecord } from "./registration.ts";

export class GrantEnded extends Error {
  constructor() {
    super("grant-ended");
    this.name = "GrantEnded";
  }
}

export class PlatformUnavailable extends Error {
  constructor() {
    super("platform-unavailable");
    this.name = "PlatformUnavailable";
  }
}

export class OAuthRefused extends Error {
  readonly code: string;

  constructor(code: string) {
    super("oauth-refused");
    this.name = "OAuthRefused";
    this.code = code;
  }
}

export type TokenSet = { accessToken: string; refreshToken: string; expiresIn: number };

export function authorizeUrl(input: {
  endpoint: string; clientId: string; redirectUri: string; scope: string;
  state: string; challenge: string; resource: string;
}): string {
  const url = new URL(input.endpoint);
  const params = {
    response_type: "code",
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    scope: input.scope,
    state: input.state,
    code_challenge: input.challenge,
    code_challenge_method: PKCE_METHOD,
    resource: input.resource,
  };
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.href;
}

type TokenRequest = { tokenEndpoint: string; clientId: string; resource: string };

export function exchangeCode(
  input: TokenRequest & { redirectUri: string; code: string; verifier: string },
  fetch = globalThis.fetch,
): Promise<TokenSet> {
  return requestTokens(input, fetch, {
    grant_type: "authorization_code",
    redirect_uri: input.redirectUri,
    code: input.code,
    code_verifier: input.verifier,
  });
}

export function refresh(input: TokenRequest & { refreshToken: string }, fetch = globalThis.fetch): Promise<TokenSet> {
  return requestTokens(input, fetch, {
    grant_type: "refresh_token",
    refresh_token: input.refreshToken,
  });
}

function isToken(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9._~+\/-]+=*$/.test(value);
}

async function requestTokens(input: TokenRequest, fetch: typeof globalThis.fetch, grant: Record<string, string>): Promise<TokenSet> {
  let response: Response;
  let payload: Record<string, unknown>;
  try {
    response = await platformRequest(fetch, input.tokenEndpoint, {
      method: "POST",
      body: new URLSearchParams({ ...grant, client_id: input.clientId, resource: input.resource }),
    });
    if (response.status >= 500 || response.status === 429) throw new PlatformUnavailable();
    const value: unknown = await response.json();
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new PlatformUnavailable();
    payload = value as Record<string, unknown>;
  } catch {
    throw new PlatformUnavailable();
  }
  if (!response.ok) {
    const code = payload.error;
    if (code === "invalid_grant") throw new GrantEnded();
    throw new OAuthRefused(typeof code === "string" ? code : "token-refused");
  }
  const { access_token, refresh_token, expires_in, token_type } = payload;
  if (!isToken(access_token) || !isToken(refresh_token)
    || typeof expires_in !== "number" || !Number.isSafeInteger(expires_in) || expires_in <= 0
    || typeof token_type !== "string" || token_type.toLowerCase() !== "bearer") {
    throw new OAuthRefused("token-response-invalid");
  }
  return { accessToken: access_token, refreshToken: refresh_token, expiresIn: expires_in };
}

export class PlatformOAuth {
  private readonly config: BrokerConfig;
  private readonly fetch: typeof globalThis.fetch;
  private discovered: Discovered;
  private client: ClientRecord;
  private recovery?: Promise<void>;

  private constructor(config: BrokerConfig, fetch: typeof globalThis.fetch, discovered: Discovered, client: ClientRecord) {
    this.config = config;
    this.fetch = fetch;
    this.discovered = discovered;
    this.client = client;
  }

  static async start(config: BrokerConfig, fetch = globalThis.fetch): Promise<PlatformOAuth> {
    const discovered = await discover(config.platformOrigin, fetch);
    const client = await ensureClient(config, discovered, fileClientStore(config.stateDir), fetch);
    return new PlatformOAuth(config, fetch, discovered, client);
  }

  authorize(state: string, challenge: string): { clientId: string; url: string } {
    const { clientId, redirectUri } = this.client;
    return {
      clientId,
      url: authorizeUrl({
        endpoint: this.discovered.authorizationEndpoint,
        clientId, redirectUri,
        scope: this.config.oauthScope,
        state, challenge,
        resource: this.discovered.resource,
      }),
    };
  }

  async exchange(clientId: string, code: string, verifier: string): Promise<TokenSet> {
    if (clientId !== this.client.clientId) throw new OAuthRefused("invalid_client");
    try {
      return await exchangeCode({
        tokenEndpoint: this.discovered.tokenEndpoint, resource: this.discovered.resource,
        clientId, redirectUri: this.client.redirectUri, code, verifier,
      }, this.fetch);
    } catch (error) {
      if (error instanceof OAuthRefused && error.code === "invalid_client") await this.recover(clientId);
      throw error;
    }
  }

  async refresh(clientId: string, refreshToken: string): Promise<TokenSet> {
    if (clientId !== this.client.clientId) throw new PlatformUnavailable();
    try {
      return await refresh({
        tokenEndpoint: this.discovered.tokenEndpoint, resource: this.discovered.resource,
        clientId, refreshToken,
      }, this.fetch);
    } catch (error) {
      if (error instanceof OAuthRefused && error.code === "invalid_client") await this.recover(clientId);
      throw error;
    }
  }

  private async recover(rejectedClientId: string): Promise<void> {
    if (this.client.clientId !== rejectedClientId) return;
    this.recovery ??= this.replaceClient(rejectedClientId).finally(() => { this.recovery = undefined; });
    await this.recovery;
  }

  private async replaceClient(rejectedClientId: string): Promise<void> {
    try {
      const discovered = await discover(this.config.platformOrigin, this.fetch);
      const client = await ensureClient(
        this.config, discovered, fileClientStore(this.config.stateDir), this.fetch, rejectedClientId,
      );
      this.discovered = discovered;
      this.client = client;
    } catch {
      throw new PlatformUnavailable();
    }
  }
}
