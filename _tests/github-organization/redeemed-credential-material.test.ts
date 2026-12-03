// sdlc:claim rel:providers/github=redeemed-credential-material=env:deployment
import { afterEach, expect, test } from "bun:test";
import declaration from "../../providers/github";

const originalFetch = globalThis.fetch;
const redemptionInput = {
  code: "one-time-code",
  redirectUri: "https://platform.example/provider-grants/callback",
  codeVerifier: "proof-key-verifier",
  client: {
    shape: "confidential" as const,
    clientId: "client-id",
    clientSecret: "client-secret",
  },
};

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test("redeems a github code into the declaration credential shape", async () => {
  let request: Request | undefined;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    request = new Request(input, init);
    return new Response(JSON.stringify({
      access_token: "gho_acquired",
      scope: "admin:org,repo",
      token_type: "bearer",
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;

  const result = await declaration.redeemAuthorizationCode(redemptionInput);

  expect(request).toBeDefined();
  expect(String(request!.url)).toBe("https://github.com/login/oauth/access_token");
  expect(request!.method).toBe("POST");
  expect(request!.headers.get("accept")).toBe("application/json");
  expect(new URLSearchParams(await request!.text())).toEqual(new URLSearchParams({
    client_id: "client-id",
    client_secret: "client-secret",
    code: "one-time-code",
    redirect_uri: "https://platform.example/provider-grants/callback",
    code_verifier: "proof-key-verifier",
  }));
  expect(result).toEqual({ outcome: "redeemed", material: { GH_TOKEN: "gho_acquired" } });
  if (result.outcome !== "redeemed") throw new Error("code was not redeemed");
  await expect(declaration.initialize(result.material, { client: null })).resolves.toEqual({
    outcome: "initialized",
    world: { GH_TOKEN: "gho_acquired" },
  });
});

test.each([
  ["non-success response", new Response("denied-response-body", { status: 401 })],
  ["missing access token", new Response(JSON.stringify({ token_type: "bearer" }))],
  ["malformed json", new Response("malformed-response-body")],
  ["oauth error", new Response(JSON.stringify({ error: "bad_verification_code" }))],
])("refuses %s without disclosing acquisition material", async (_name, response) => {
  globalThis.fetch = (async () => response) as unknown as typeof fetch;

  const result = await declaration.redeemAuthorizationCode(redemptionInput);

  expect(result).toEqual({
    outcome: "refused",
    reason: "github-credential-acquisition-refused",
  });
  const serialized = JSON.stringify(result);
  for (const secret of [
    "client-secret",
    "one-time-code",
    "proof-key-verifier",
    "denied-response-body",
    "malformed-response-body",
    "gho_acquired",
  ]) {
    expect(serialized).not.toContain(secret);
  }
});
