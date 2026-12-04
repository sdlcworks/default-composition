import { createServer, STATUS_CODES, type IncomingMessage, type OutgoingHttpHeaders, type Server } from "node:http";
import type { BrokerConfig } from "./config.ts";
import { BROKER_CALLBACK_PATH, BROKER_HANDOFF_PATH, CALLBACK_RELAY_PATH, MACHINE_NAME_PATTERN, OAUTH_STATE_BYTES } from "./constants.ts";
import { admitsPrincipal, type MachineRegistry, type MachineRegistration } from "./machines.ts";
import { PlatformUnavailable } from "./oauth.ts";
import { createPkce, randomToken } from "./pkce.ts";
import { resolvePrincipal } from "./principal.ts";
import { forwardHttp, forwardUpgrade, type ForwardedRequest, type PrivateTarget } from "./proxy.ts";
import type { PlatformOAuth } from "./registration.ts";
import { EdgeSessions, HandoffTickets, OAuthTransactions, sessionCookie, sessionIdFromCookie, type EdgeSession } from "./sessions.ts";

type Reply = { status: number; body?: string; location?: string; cookie?: string };
type Decision = Reply | { session: EdgeSession; target: PrivateTarget; forward: ForwardedRequest; conveyance: Reply };

const NOT_FOUND: Reply = { status: 404, body: "This machine is unavailable." };
const EXPIRED: Reply = { status: 400, body: "This sign-in link has expired. Return to your machine and try again." };
const WRONG_MEMBER: Reply = { status: 403, body: "This machine belongs to another member." };
const UNAVAILABLE: Reply = { status: 503, body: "The platform sign-in service is unavailable. Return to your machine and try again." };
const UNAUTHORIZED: Reply = { status: 401 };

function redirect(location: string, cookie?: string): Reply {
  return { status: 302, location, cookie };
}

function headers(reply: Reply): OutgoingHttpHeaders {
  return {
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "content-type": "text/plain; charset=utf-8",
    ...(reply.location ? { location: reply.location } : {}),
    ...(reply.cookie ? { "set-cookie": reply.cookie } : {}),
  };
}

function singleHeader(req: IncomingMessage, name: string): string | undefined {
  const values = req.headersDistinct[name];
  if (values?.length === 1) return values[0];
}

function requestOrigin(config: BrokerConfig, req: IncomingMessage): { host: string; hostname: string; protocol: "http" | "https" } | undefined {
  const trusted = config.isTrustedFront(req.socket.remoteAddress);
  const given = trusted && req.headersDistinct["x-forwarded-host"]
    ? singleHeader(req, "x-forwarded-host")
    : singleHeader(req, "host");
  if (!given || !/^[a-z0-9.-]+(?::\d+)?$/i.test(given)) return;
  const url = URL.parse(`https://${given}`);
  if (!url) return;
  const protocol = trusted && singleHeader(req, "x-forwarded-proto") === "https" ? "https" : "http";
  return { host: url.host, hostname: url.hostname, protocol };
}

function requestPath(req: IncomingMessage): { path: string; query: URLSearchParams; raw: string } | undefined {
  const raw = req.url;
  if (!raw || !raw.startsWith("/") || raw.includes("#")) return;
  const separator = raw.indexOf("?");
  if (separator === -1) return { path: raw, query: new URLSearchParams(), raw };
  return { path: raw.slice(0, separator), query: new URLSearchParams(raw.slice(separator + 1)), raw };
}

function uniqueParam(query: URLSearchParams, name: string): string | undefined {
  const values = query.getAll(name);
  if (values.length === 1 && values[0]) return values[0];
}

function targetFor(address: NonNullable<MachineRegistration["private"]>, path: string): PrivateTarget {
  const { host, adePort, relayPort } = address;
  return { host, port: path === CALLBACK_RELAY_PATH ? relayPort : adePort };
}

const PREVIEW_HOST_PATTERN = /^([1-9][0-9]{3,4})-([a-z0-9][a-z0-9-]*)$/;

function previewOf(label: string): { port: number; machineName: string } | undefined {
  const match = PREVIEW_HOST_PATTERN.exec(label);
  if (!match) return;
  const port = Number(match[1]);
  if (port < 1024 || port > 65535 || !MACHINE_NAME_PATTERN.test(match[2]!)) return;
  return { port, machineName: match[2]! };
}

export function createPublicServer(
  config: BrokerConfig, machines: MachineRegistry, oauth: PlatformOAuth, now: () => number = Date.now,
): Server {
  const transactions = new OAuthTransactions();
  const handoffs = new HandoffTickets();
  const sessions = new EdgeSessions((id, token) => oauth.refresh(id, token), now);
  const apex = new URL(config.apexOrigin);
  const suffix = `.${config.machineDomain}`;

  function signIn(machineName: string, returnPath: string): Reply {
    const state = randomToken(OAUTH_STATE_BYTES);
    const { verifier, challenge } = createPkce();
    const authorization = oauth.authorize(state, challenge);
    const path = /^\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\/?$/.test(returnPath) ? returnPath : "/";
    transactions.start(state, { machineName, returnPath: path, verifier, clientId: authorization.clientId }, now());
    return redirect(authorization.url);
  }

  async function finishSignIn(query: URLSearchParams): Promise<Reply> {
    const state = uniqueParam(query, "state");
    const transaction = state && transactions.consume(state, now());
    const code = uniqueParam(query, "code");
    if (!transaction || !code || query.has("error")) return EXPIRED;
    try {
      const requestedAt = now();
      const tokens = await oauth.exchange(transaction.clientId, code, transaction.verifier);
      const { principalId } = await resolvePrincipal(config.platformOrigin, tokens.accessToken);
      const session = sessions.create({
        machineName: transaction.machineName, principalId, clientId: transaction.clientId, tokens, requestedAt,
      });
      const ticket = handoffs.issue(session, transaction.returnPath, now());
      return redirect(`https://${session.machineName}${suffix}${BROKER_HANDOFF_PATH}?ticket=${ticket}`);
    } catch (error) {
      return error instanceof PlatformUnavailable ? UNAVAILABLE : EXPIRED;
    }
  }

  async function decide(req: IncomingMessage, upgrade = false): Promise<Decision> {
    const origin = requestOrigin(config, req);
    const destination = requestPath(req);
    if (!origin || !destination) return NOT_FOUND;
    if (origin.host === apex.host) {
      if (!upgrade && req.method === "GET" && destination.path === BROKER_CALLBACK_PATH) {
        return finishSignIn(destination.query);
      }
      return NOT_FOUND;
    }

    const label = origin.hostname.endsWith(suffix) ? origin.hostname.slice(0, -suffix.length) : "";
    if (!MACHINE_NAME_PATTERN.test(label)) return NOT_FOUND;
    const preview = machines.get(label) ? undefined : previewOf(label);
    const machineName = preview ? preview.machineName : label;
    const registered = machines.get(machineName);
    if (!registered) return NOT_FOUND;

    if (destination.path === BROKER_HANDOFF_PATH) {
      const ticket = !upgrade && req.method === "GET" ? uniqueParam(destination.query, "ticket") : undefined;
      const handoff = ticket ? handoffs.consume(ticket, label, now()) : undefined;
      const session = sessions.get(handoff?.sessionId, label);
      if (registered.standing === "retired" && !admitsPrincipal(registered, session?.principalId)) return NOT_FOUND;
      return session && handoff ? redirect(handoff.returnPath, sessionCookie(session.id)) : EXPIRED;
    }

    const session = sessions.get(sessionIdFromCookie(req.headers.cookie), label);
    if (registered.standing === "retired" && !admitsPrincipal(registered, session?.principalId)) {
      return NOT_FOUND;
    }
    const previousCredentials = session && [session.accessToken, session.refreshToken];
    const admitted = session && await sessions.renewIfDue(session, now());
    const registration = machines.get(machineName);
    if (!registration) return NOT_FOUND;
    if (registration.standing === "retired" && (!admitted || !admitsPrincipal(registration, session.principalId))) {
      return NOT_FOUND;
    }
    if (!admitted) {
      return !upgrade && (req.method === "GET" || req.method === "HEAD") ? signIn(label, destination.raw) : UNAUTHORIZED;
    }
    if (!admitsPrincipal(registration, session.principalId)) return WRONG_MEMBER;

    const conveyance = redirect(config.consoleMachineUrl.replaceAll("{machineName}", machineName));
    if (registration.standing !== "running" || !registration.private) return conveyance;
    if (preview && (preview.port === registration.private.adePort || preview.port === registration.private.relayPort)) {
      return NOT_FOUND;
    }
    return {
      session,
      target: preview
        ? { host: registration.private.host, port: preview.port }
        : targetFor(registration.private, destination.path),
      forward: {
        host: origin.host, protocol: origin.protocol,
        isCredential: (value) => value === session.id || value === session.handoffTicket
          || value === session.accessToken || value === session.refreshToken || previousCredentials?.includes(value) === true,
      },
      conveyance,
    };
  }

  const server = createServer((req, res) => {
    function reply(result: Reply) {
      if (res.destroyed) return;
      req.resume();
      res.writeHead(result.status, headers(result)).end(req.method === "HEAD" ? undefined : result.body);
    }
    void decide(req).then((result) => {
      if (res.destroyed) return;
      if ("status" in result) reply(result);
      else forwardHttp(req, res, result.target, result.forward, () => reply(result.conveyance));
    }).catch(() => reply(UNAVAILABLE));
  });

  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => socket.destroy());
    socket.pause();
    function reply(result: Reply) {
      if (socket.destroyed) return;
      const body = result.body ?? "";
      const lines = [`HTTP/1.1 ${result.status} ${STATUS_CODES[result.status]}`];
      for (const [name, value] of Object.entries(headers(result))) lines.push(`${name}: ${value}`);
      lines.push("Connection: close", `Content-Length: ${Buffer.byteLength(body)}`, "", body);
      socket.end(lines.join("\r\n"));
    }
    void decide(req, true).then((result) => {
      if (socket.destroyed) return;
      if ("status" in result) reply(result);
      else if (req.method !== "GET" || singleHeader(req, "upgrade")?.toLowerCase() !== "websocket") reply({ status: 400 });
      else {
        const unwatch = sessions.watch(result.session, () => socket.destroy());
        socket.once("close", unwatch);
        if (!socket.destroyed) {
          forwardUpgrade(req, socket, head, result.target, result.forward, () => reply(result.conveyance));
        }
      }
    }).catch(() => reply(UNAVAILABLE));
  });
  return server;
}
