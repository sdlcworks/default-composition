import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type IncomingMessage } from "node:http";
import type { TestContext } from "node:test";

export type Exchange = {
  method: string;
  path: string;
  body?: object;
  status?: number;
  response?: unknown;
  disconnect?: boolean;
};

export async function requestBody(request: IncomingMessage): Promise<unknown> {
  const parts: Buffer[] = [];
  for await (const part of request) parts.push(part);
  return parts.length ? JSON.parse(Buffer.concat(parts).toString("utf8")) : undefined;
}

export async function fakePlatform(t: TestContext, exchanges: Exchange[]): Promise<string> {
  const failures: unknown[] = [];
  const server = createServer(async (request, response) => {
    const exchange = exchanges.shift();
    try {
      assert.ok(exchange, "unexpected request " + request.url);
      assert.equal(request.method, exchange.method);
      assert.equal(request.url, exchange.path);
      assert.equal(request.headers["x-api-secret"], "operator-test");
      assert.equal(request.headers.authorization, undefined);
      assert.equal(request.headers.accept, "application/json");
      assert.equal(request.headers["content-type"], exchange.body ? "application/json" : undefined);
      assert.deepEqual(await requestBody(request), exchange.body);
      if (exchange.disconnect) {
        request.socket.destroy();
        return;
      }
      response.writeHead(exchange.status ?? 200, { "content-type": "application/json" });
      response.end(JSON.stringify(exchange.response));
    } catch (error) {
      failures.push(error);
      response.writeHead(500).end();
    }
  });
  t.after(async () => {
    server.close();
    server.closeAllConnections();
    await once(server, "close");
    assert.deepEqual(failures, []);
    assert.deepEqual(exchanges, []);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return "http://127.0.0.1:" + address.port;
}

export function success(data: unknown) {
  return { message: "Success.", data };
}

export function rejection(kind: string) {
  return { message: "Private response detail", detail: { kind, data: { opaque: "private" } } };
}
