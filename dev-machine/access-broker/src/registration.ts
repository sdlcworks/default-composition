import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { BrokerConfig } from "./config.ts";
import { BROKER_CALLBACK_PATH, BROKER_CLIENT_NAME } from "./constants.ts";
import { platformRequest, type Discovered } from "./discovery.ts";
import { randomToken } from "./pkce.ts";

export type ClientRecord = { clientId: string; redirectUri: string; registeredAt: string };
export type ClientStore = {
  read(): Promise<ClientRecord | undefined>;
  write(record: ClientRecord): Promise<void>;
};

export function fileClientStore(stateDir: string): ClientStore {
  const path = join(stateDir, "client.json");
  return {
    async read() {
      let content: string;
      try {
        content = await readFile(path, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw new Error("client-record-unavailable");
      }
      try {
        const { clientId, redirectUri, registeredAt } = JSON.parse(content) as Partial<ClientRecord>;
        if (typeof clientId === "string" && clientId.trim() && typeof redirectUri === "string"
          && typeof registeredAt === "string" && Number.isFinite(Date.parse(registeredAt))) {
          return { clientId, redirectUri, registeredAt };
        }
      } catch {
        throw new Error("client-record-invalid");
      }
      throw new Error("client-record-invalid");
    },
    async write(record) {
      const temporary = join(stateDir, `.client-${randomToken(12)}.json`);
      try {
        await mkdir(stateDir, { recursive: true, mode: 0o700 });
        await writeFile(temporary, JSON.stringify(record) + "\n", { flag: "wx", mode: 0o600 });
        await rename(temporary, path);
      } catch {
        await rm(temporary, { force: true }).catch(() => {});
        throw new Error("client-record-unavailable");
      }
    },
  };
}

export async function ensureClient(
  config: BrokerConfig,
  discovered: Discovered,
  store: ClientStore,
  fetch = globalThis.fetch,
  rejectedClientId?: string,
): Promise<ClientRecord> {
  const redirectUri = config.apexOrigin + BROKER_CALLBACK_PATH;
  const previous = await store.read();
  if (previous?.redirectUri === redirectUri && previous.clientId !== rejectedClientId) return previous;

  let clientId: unknown;
  try {
    const response = await platformRequest(fetch, discovered.registrationEndpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: BROKER_CLIENT_NAME,
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        scope: config.oauthScope,
      }),
    });
    if (response.ok) ({ client_id: clientId } = await response.json());
  } catch {
    throw new Error("client-registration-refused");
  }
  if (typeof clientId !== "string" || !clientId.trim()) throw new Error("client-registration-refused");
  const record = { clientId, redirectUri, registeredAt: new Date().toISOString() };
  await store.write(record);
  return record;
}
