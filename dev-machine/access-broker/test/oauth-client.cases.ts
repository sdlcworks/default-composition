import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { loadConfig } from "../src/config.ts";
import { discover } from "../src/discovery.ts";
import { GrantEnded, OAuthRefused, PlatformUnavailable, refresh } from "../src/oauth.ts";
import { createPkce } from "../src/pkce.ts";
import { resolvePrincipal } from "../src/principal.ts";
import { ensureClient, fileClientStore, PlatformOAuth } from "../src/registration.ts";
import { ACCESS_TOKEN, platformEnv, platformFixture, PRINCIPAL, REFRESH_TOKEN } from "./platform-fixture.ts";

test("discovery reads both metadata documents and refuses non-loopback HTTP endpoints", async (t) => {
  const platform = await platformFixture(t);
  const metadata = await discover(platform.origin);
  assert.deepEqual(platform.requests, ["/.well-known/oauth-protected-resource", "/.well-known/oauth-authorization-server"]);
  assert.deepEqual(metadata, {
    resource: platform.origin + "/mcp",
    authorizationEndpoint: platform.origin + "/oauth/authorize",
    tokenEndpoint: platform.origin + "/oauth/token",
    registrationEndpoint: platform.origin + "/oauth/register",
  });
  platform.behavior.tokenEndpoint = "http://example.test/oauth/token";
  await assert.rejects(discover(platform.origin), /discovery-incomplete/);
});

test("dynamic registration sends only public client metadata and reuses the record across starts", async (t) => {
  const platform = await platformFixture(t);
  const config = loadConfig(platformEnv(platform));
  const discovered = await discover(config.platformOrigin);
  const first = await ensureClient(config, discovered, fileClientStore(config.stateDir));
  const second = await ensureClient(config, discovered, fileClientStore(config.stateDir));
  assert.deepEqual(first, second);
  assert.equal(first.clientId, "client-1");
  assert.deepEqual(platform.registrations, [{
    client_name: "machine-access-broker",
    redirect_uris: ["https://broker.example.test/_broker/callback"],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    scope: "platform",
  }]);
  const record: unknown = JSON.parse(await readFile(join(config.stateDir, "client.json"), "utf8"));
  assert.deepEqual(record, { clientId: first.clientId, redirectUri: first.redirectUri, registeredAt: first.registeredAt });
});

test("a changed callback origin registers a new OAuth client", async (t) => {
  const platform = await platformFixture(t);
  await PlatformOAuth.start(loadConfig(platformEnv(platform)));
  await PlatformOAuth.start(loadConfig(platformEnv(platform, { BROKER_APEX_ORIGIN: "https://new.example.test" })));
  assert.equal(platform.registrations.length, 2);
  assert.deepEqual(platform.registrations[1], {
    ...platform.registrations[0] as object,
    redirect_uris: ["https://new.example.test/_broker/callback"],
  });
});

test("authorization uses S256 and code exchange sends the transaction's verifier and resource", async (t) => {
  const platform = await platformFixture(t);
  const oauth = await PlatformOAuth.start(loadConfig(platformEnv(platform)));
  const pkce = createPkce();
  assert.match(pkce.verifier, /^[A-Za-z0-9_-]{43}$/);
  const authorization = oauth.authorize("transaction", pkce.challenge);
  const url = new URL(authorization.url);
  assert.equal(url.pathname, "/oauth/authorize");
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    response_type: "code",
    client_id: "client-1",
    redirect_uri: "https://broker.example.test/_broker/callback",
    scope: "platform",
    state: "transaction",
    code_challenge: createHash("sha256").update(pkce.verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource: platform.origin + "/mcp",
  });
  assert.deepEqual(await oauth.exchange(authorization.clientId, "approved-code", pkce.verifier), {
    accessToken: ACCESS_TOKEN, refreshToken: REFRESH_TOKEN, expiresIn: 180,
  });
  assert.deepEqual(Object.fromEntries(platform.forms[0]), {
    grant_type: "authorization_code",
    client_id: "client-1",
    redirect_uri: "https://broker.example.test/_broker/callback",
    code: "approved-code",
    code_verifier: pkce.verifier,
    resource: platform.origin + "/mcp",
  });
});

test("refresh maps a dead grant, a service outage and another OAuth refusal separately", async (t) => {
  const platform = await platformFixture(t);
  const input = {
    tokenEndpoint: platform.origin + "/oauth/token",
    clientId: "client-1",
    refreshToken: REFRESH_TOKEN,
    resource: platform.origin + "/mcp",
  };
  platform.behavior.refreshStatus = 400;
  await assert.rejects(refresh(input), GrantEnded);
  assert.deepEqual(Object.fromEntries(platform.forms[0]), {
    grant_type: "refresh_token", client_id: "client-1", refresh_token: REFRESH_TOKEN, resource: platform.origin + "/mcp",
  });
  platform.behavior.oauthError = "invalid_scope";
  await assert.rejects(refresh(input), (error) => error instanceof OAuthRefused && error.code === "invalid_scope");
  platform.behavior.refreshStatus = 503;
  await assert.rejects(refresh(input), PlatformUnavailable);
});

test("invalid_client refreshes discovery and registration for the next sign-in", async (t) => {
  const platform = await platformFixture(t);
  const oauth = await PlatformOAuth.start(loadConfig(platformEnv(platform)));
  const authorization = oauth.authorize("transaction", "challenge");
  platform.behavior.exchangeStatus = 401;
  platform.behavior.oauthError = "invalid_client";
  await assert.rejects(oauth.exchange(authorization.clientId, "one-use-code", "verifier"), OAuthRefused);
  assert.equal(platform.requests.filter((path) => path === "/.well-known/oauth-authorization-server").length, 2);
  assert.equal(platform.registrations.length, 2);
  assert.equal(oauth.authorize("another-transaction", "challenge").clientId, "client-2");
  assert.equal(platform.forms.length, 1);
});

test("the platform resolves the bearer to a principal and names rejection separately from unavailability", async (t) => {
  const platform = await platformFixture(t);
  assert.deepEqual(await resolvePrincipal(platform.origin, ACCESS_TOKEN), {
    principalId: PRINCIPAL, activeOrganizationId: "organization-alpha",
  });
  assert.deepEqual(platform.presented, ["Bearer " + ACCESS_TOKEN]);
  platform.behavior.organizationId = "";
  assert.equal((await resolvePrincipal(platform.origin, ACCESS_TOKEN)).activeOrganizationId, null);
  for (const status of [401, 403]) {
    platform.behavior.identityStatus = status;
    await assert.rejects(resolvePrincipal(platform.origin, ACCESS_TOKEN), GrantEnded);
  }
  platform.behavior.identityStatus = 503;
  await assert.rejects(resolvePrincipal(platform.origin, ACCESS_TOKEN), PlatformUnavailable);
});
