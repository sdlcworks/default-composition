// sdlc:claim node:ade-resident-supervisor
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { CredentialStanding } from "./code-host/credentials.ts";
import { dispatch, type CommandContext } from "./commands.ts";
import { generateEnvironmentKey } from "./pairing/seal.ts";
import { parseCommand, SEAT_COORDINATE_PATTERN, type SeatCommand, type SeatWitness } from "./protocol.ts";
import { SeatKeeper } from "./seat/keeper.ts";
import { chooseModelSelection, seatLaunchCommandId, seatThreadId, type RpcSocket } from "./seat/register.ts";
import { readSeatState, writeSeatState } from "./seat/state.ts";
import { TestimonyState } from "./testimony.ts";

const seatId = "5f0c7a52-3c1e-4c55-9d8e-1a2b3c4d5e6f";
const workspaceId = "0d6f8f4e-7b1a-4d8c-9a3e-6f5e4d3c2b1a";
const revision = "a".repeat(40);
const environmentId = "9a3409d8-0000-4000-8000-000000000001";
const projectId = "5997e86e-32ca-444d-a183-35bfb918c191";
const now = Date.parse("2026-12-04T12:00:00Z");
const at = () => new Date(now).toISOString();
const conductionKey = generateEnvironmentKey().publicKey;
const successorKey = generateEnvironmentKey().publicKey;
const WRITES = new Set(["clone", "checkout", "reset", "clean", "rm", "fetch", "pull"]);

function seatCommand(overrides: Partial<SeatCommand> = {}): SeatCommand {
  return {
    version: 1, commandId: seatId + "-1", kind: "workspace-seat", seatId, epoch: 1, principalId: "principal", workspaceId,
    roots: [{ path: "main/app", provider: "github", owner: "acme", repository: "app", revision }],
    environmentPublicKey: conductionKey,
    ...overrides,
  };
}

type FakeRepo = { head: string; origin: string };
type EditorState = { projects: Array<Record<string, unknown>>; launches: Map<string, string> };

async function repo(dir: string): Promise<FakeRepo | null> {
  try {
    return JSON.parse(await readFile(join(dir, ".fake-git.json"), "utf8"));
  } catch {
    return null;
  }
}

async function fixture(options: {
  credential?: CredentialStanding | CredentialStanding[];
  healthy?: boolean;
  cloneFails?: boolean;
  projectsAt?: (placement: string) => Array<Record<string, unknown>>;
  providers?: unknown[];
  beforePlace?: () => Promise<void>;
  home?: string;
  stateDir?: string;
  key?: string;
  editorState?: EditorState;
  threadDeleted?: boolean;
} = {}) {
  const home = options.home ?? await mkdtemp(join(tmpdir(), "seat-home-"));
  const stateDir = options.stateDir ?? await mkdtemp(join(tmpdir(), "seat-state-"));
  const git: Array<{ args: string[]; principal?: string }> = [];
  const t3: string[][] = [];
  const requests: Array<{ tag: string; payload: unknown }> = [];
  const witnesses: SeatWitness[] = [];
  const credentials = [options.credential ?? "configured"].flat();
  const editorState: EditorState = options.editorState ?? {
    projects: options.projectsAt?.(join(home, "workspaces", workspaceId, "main", "app")) ?? [], launches: new Map(),
  };
  const keeper = new SeatKeeper({
    stateDir, environmentPublicKey: options.key ?? conductionKey, now: () => now, witness: witness => witnesses.push(structuredClone(witness)), report: () => undefined,
    machine: {
      home,
      async userScript(script, args) {
        if (args[0] === "place") await options.beforePlace?.();
        return execFileSync(process.execPath, ["--input-type=commonjs", "-e", script, "--", ...args], { encoding: "utf8" });
      },
      async git(args, _timeout, principal) {
        git.push({ args, ...(principal !== undefined && { principal }) });
        if (args[0] === "clone") {
          if (options.cloneFails) throw new Error("supervisor-executable-failed");
          const target = args.at(-1)!;
          await mkdir(target);
          await writeFile(join(target, ".fake-git.json"), JSON.stringify({ head: "", origin: args.at(-2) }));
          return "";
        }
        const dir = args[1];
        const state = await repo(dir);
        if (!state) throw new Error("supervisor-executable-failed");
        if (args[2] === "checkout") {
          await writeFile(join(dir, ".fake-git.json"), JSON.stringify({ ...state, head: args.at(-1) }));
          return "";
        }
        if (args.includes("--show-prefix")) return "\n";
        if (args.includes("get-url")) return state.origin + "\n";
        if (args.includes("--verify")) return state.head + "\n";
        throw new Error("unexpected-git");
      },
      async credential() {
        return credentials.length > 1 ? credentials.shift()! : credentials[0];
      },
    },
    editor: {
      origin: () => "http://10.0.0.5:6768",
      healthy: async () => options.healthy ?? true,
      async t3(args) {
        t3.push(args);
        if (args[0] === "auth") return "token-value\n";
        if (args[0] === "project") editorState.projects = [{ id: projectId, workspaceRoot: args[2], deletedAt: null, archivedAt: null }];
        return "";
      },
      async fetch(input, init) {
        const url = new URL(String(input));
        if (url.pathname === "/.well-known/t3/environment") return Response.json({ environmentId });
        assert.equal(new Headers(init?.headers).get("authorization"), "Bearer token-value");
        if (url.pathname === "/api/projects") return Response.json({ projects: editorState.projects });
        if (url.pathname === "/api/auth/websocket-ticket/rpc") return Response.json({ ticket: "ticket-value", expiresAt: "2026-12-04T12:05:00Z" });
        return new Response(null, { status: 404 });
      },
      socket(url) {
        const parsed = new URL(url);
        assert.equal(parsed.protocol, "ws:");
        assert.equal(parsed.searchParams.get("wsTicket"), "ticket-value");
        assert.equal(parsed.searchParams.get("orchestrationProtocol"), "2");
        const listeners = new Map<string, Array<(event: { data?: unknown }) => void>>();
        const emit = (type: string, event: { data?: unknown } = {}) => { for (const listener of listeners.get(type) ?? []) listener(event); };
        setImmediate(() => emit("open"));
        const socket: RpcSocket = {
          addEventListener(type, listener) { listeners.set(type, [...(listeners.get(type) ?? []), listener]); },
          close() { emit("close"); },
          send(data) {
            const request = JSON.parse(data);
            requests.push({ tag: request.tag, payload: request.payload });
            let value: unknown;
            if (request.tag === "server.getConfig") {
              value = { providers: options.providers ?? [{ instanceId: "codex", enabled: true, status: "ready", models: [{ slug: "gpt-5", isDefault: true }] }], settings: {} };
            } else {
              const known = editorState.launches.get(request.payload.commandId);
              const threadId = known ?? request.payload.threadId;
              editorState.launches.set(request.payload.commandId, threadId);
              value = {
                threadId, resumed: known !== undefined,
                projection: { thread: { id: threadId, projectId: request.payload.projectId, deletedAt: options.threadDeleted ? at() : null, archivedAt: null }, runs: [] },
              };
            }
            setImmediate(() => emit("message", { data: JSON.stringify({ _tag: "Exit", requestId: request.id, exit: { _tag: "Success", value } }) }));
          },
        };
        return socket;
      },
    },
  });
  const run = async (command = seatCommand()) => {
    keeper.accept(command);
    await keeper.settled();
    return witnesses.at(-1)!;
  };
  const placement = join(home, "workspaces", workspaceId, "main", "app");
  const cleanup = async () => { await rm(home, { recursive: true, force: true }); await rm(stateDir, { recursive: true, force: true }); };
  return { home, stateDir, git, t3, requests, witnesses, run, placement, cleanup, keeper, editorState };
}

test("parses a well-formed workspace-seat command and refuses unsafe or malformed fields", () => {
  const command = seatCommand();
  assert.deepEqual(parseCommand(command), command);
  const root = command.roots[0];
  for (const bad of [
    { ...command, roots: [{ ...root, path: "../outside" }] },
    { ...command, roots: [{ ...root, path: "main/../app" }] },
    { ...command, roots: [{ ...root, path: "/etc" }] },
    { ...command, roots: [{ ...root, path: "." }] },
    { ...command, roots: [{ ...root, revision: "abc" }] },
    { ...command, roots: [{ ...root, owner: "acme/evil" }] },
    { ...command, roots: [{ ...root, repository: ".." }] },
    { ...command, roots: [{ ...root, provider: "gitlab" }] },
    { ...command, roots: [root, { ...root, path: "main/app/nested" }] },
    { ...command, roots: Array.from({ length: 17 }, (_, i) => ({ ...root, path: "r" + i })) },
    { ...command, roots: [] },
    { ...command, epoch: 0, commandId: seatId + "-0" },
    { ...command, commandId: "other-1" },
    { ...command, seatId: "not-a-uuid", commandId: "not-a-uuid-1" },
    { ...command, principalId: "a b" },
    { ...command, environmentPublicKey: "not-a-key" },
    { ...command, extra: true },
  ]) {
    assert.throws(() => parseCommand(bad), /command-malformed/);
  }
});

test("fresh placement clones under the holder's code-host principal and checks out the exact revision", async () => {
  const seat = await fixture();
  try {
    const witness = await seat.run();
    assert.deepEqual(seat.witnesses.map(entry => entry.stage), ["conveying", "materializing", "seated"]);
    assert.equal(witness.refusal, null);
    assert.deepEqual(witness.roots, [{ path: "main/app", baseIdentity: revision, remote: "https://github.com/acme/app" }]);
    const clone = seat.git.find(call => call.args[0] === "clone")!;
    assert.deepEqual(clone.args.slice(0, 5), ["clone", "--quiet", "--no-checkout", "--", "https://github.com/acme/app.git"]);
    assert.equal(clone.principal, "principal");
    assert(!clone.args.at(-1)!.startsWith(join(seat.home, "workspaces", workspaceId)));
    assert(seat.git.some(call => call.args.join(" ").endsWith("checkout --quiet --detach " + revision)));
    assert.equal(seat.git.filter(call => call.principal !== undefined).length, 1);
    assert.deepEqual(await repo(seat.placement), { head: revision, origin: "https://github.com/acme/app.git" });
    assert.deepEqual(await readdir(join(seat.home, "workspaces", ".seat-staging")), []);
    assert.deepEqual((await readSeatState(seat.stateDir, seatId))?.materialized, { "main/app": revision });
  } finally {
    await seat.cleanup();
  }
});

test("registers the placement in T3 through an idle launch and reports the coordinate", async () => {
  const seat = await fixture();
  try {
    const witness = await seat.run();
    assert.equal(witness.stage, "seated");
    const threadId = seatThreadId(seatId);
    assert.equal(witness.coordinate, "/" + environmentId + "/" + threadId);
    assert.match(witness.coordinate!, SEAT_COORDINATE_PATTERN);
    assert.match(threadId, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.deepEqual(seat.t3.find(args => args[0] === "project"), ["project", "add", seat.placement]);
    const issued = seat.t3.find(args => args[0] === "auth")!;
    assert.deepEqual(issued.filter((_, i) => issued[i - 1] === "--scope"), ["orchestration:read", "orchestration:operate"]);
    assert.deepEqual(seat.requests.map(request => request.tag), ["server.getConfig", "orchestration.launchThread"]);
    const launch = seat.requests[1].payload as Record<string, unknown>;
    assert.deepEqual(launch, {
      commandId: seatLaunchCommandId(seatId), threadId, projectId, title: "app",
      modelSelection: { instanceId: "codex", model: "gpt-5" }, runtimeMode: "approval-required", interactionMode: "default",
      workspaceStrategy: { type: "root" },
    });
    assert(!Object.hasOwn(launch, "initialMessage"));
  } finally {
    await seat.cleanup();
  }
});

test("an existing project is reused, not added again", async () => {
  const seat = await fixture({ projectsAt: placement => [
    { id: "archived", workspaceRoot: placement, deletedAt: null, archivedAt: "2026-12-01T00:00:00Z" },
    { id: projectId, workspaceRoot: placement, deletedAt: null, archivedAt: null },
  ] });
  try {
    const witness = await seat.run();
    assert.equal(witness.stage, "seated");
    assert(!seat.t3.some(args => args[0] === "project"));
    assert.equal((seat.requests[1].payload as { projectId: string }).projectId, projectId);
  } finally {
    await seat.cleanup();
  }
});

test("existing foreign placement is refused as placement-divergent and left untouched", async () => {
  const seat = await fixture();
  try {
    await mkdir(seat.placement, { recursive: true });
    await writeFile(join(seat.placement, ".fake-git.json"), JSON.stringify({ head: "b".repeat(40), origin: "https://github.com/acme/app.git" }));
    await writeFile(join(seat.placement, "work.txt"), "member work");
    const witness = await seat.run();
    assert.deepEqual({ stage: witness.stage, refusal: witness.refusal, coordinate: witness.coordinate }, { stage: "refused", refusal: "placement-divergent", coordinate: null });
    assert(!seat.git.some(call => WRITES.has(call.args[0]) || WRITES.has(call.args[2])));
    assert.equal(await readFile(join(seat.placement, "work.txt"), "utf8"), "member work");
    assert.deepEqual(seat.t3, []);
  } finally {
    await seat.cleanup();
  }
});

test("a placement whose origin differs is refused even at the requested revision", async () => {
  const seat = await fixture();
  try {
    await mkdir(seat.placement, { recursive: true });
    await writeFile(join(seat.placement, ".fake-git.json"), JSON.stringify({ head: revision, origin: "https://github.com/other/app.git" }));
    assert.equal((await seat.run()).refusal, "placement-divergent");
  } finally {
    await seat.cleanup();
  }
});

test("reseat keeps prior placement and reports its materialized base", async () => {
  const seat = await fixture();
  try {
    await mkdir(seat.placement, { recursive: true });
    await writeFile(join(seat.placement, ".fake-git.json"), JSON.stringify({ head: "c".repeat(40), origin: "https://github.com/acme/app" }));
    const coordinate = "/" + environmentId + "/" + seatThreadId(seatId);
    await writeSeatState(seat.stateDir, seatId, { epoch: 1, conduction: conductionKey, witness: null, materialized: { "main/app": revision } });
    const witness = await seat.run(seatCommand({ epoch: 2, commandId: seatId + "-2" }));
    assert.equal(witness.stage, "seated");
    assert.equal(witness.coordinate, coordinate);
    assert.deepEqual(witness.roots, [{ path: "main/app", baseIdentity: revision, remote: "https://github.com/acme/app" }]);
    assert(!seat.git.some(call => WRITES.has(call.args[0]) || WRITES.has(call.args[2])));
    assert.deepEqual((seat.requests.at(-1)?.payload as { commandId: string }).commandId, seatLaunchCommandId(seatId));
  } finally {
    await seat.cleanup();
  }
});

test("credential refusal is named source-credential-absent", async () => {
  for (const [credential, cloneFails, expected, clones] of [
    ["absent", false, "source-credential-absent", 0],
    ["withdrawn", false, "source-credential-absent", 0],
    [["configured", "expired"], true, "source-credential-absent", 1],
    ["configured", true, "source-unavailable", 1],
  ] as const) {
    const seat = await fixture({ credential: [credential].flat() as CredentialStanding[], cloneFails });
    try {
      const witness = await seat.run();
      assert.deepEqual({ stage: witness.stage, refusal: witness.refusal }, { stage: "refused", refusal: expected });
      assert.equal(seat.git.filter(call => call.args[0] === "clone").length, clones);
      assert(!existsSync(seat.placement));
      assert.deepEqual(seat.t3, []);
    } finally {
      await seat.cleanup();
    }
  }
});

test("same seatId and epoch is served once", async () => {
  const seat = await fixture();
  try {
    const first = await seat.run();
    const calls = { git: seat.git.length, t3: seat.t3.length, requests: seat.requests.length };
    const replay = await seat.run();
    assert.deepEqual(replay, first);
    assert.deepEqual({ git: seat.git.length, t3: seat.t3.length, requests: seat.requests.length }, calls);
    await seat.run(seatCommand({ epoch: 0 as never }));
    assert.deepEqual(seat.witnesses.at(-1), first);
  } finally {
    await seat.cleanup();
  }
});

test("an interrupted seat resumes from its persisted stage without duplicating the checkout or the thread", async () => {
  const seat = await fixture();
  try {
    await writeSeatState(seat.stateDir, seatId, {
      epoch: 1, conduction: conductionKey, materialized: {},
      witness: { seatId, epoch: 1, stage: "materializing", at: new Date(now).toISOString(), coordinate: null, roots: [], refusal: null },
    });
    await mkdir(join(seat.home, "workspaces", ".seat-staging", seatId + "-0", "checkout", "partial"), { recursive: true });
    const witness = await seat.run();
    assert.equal(witness.stage, "seated");
    assert.equal(seat.git.filter(call => call.args[0] === "clone").length, 1);
    assert.deepEqual(await readdir(join(seat.home, "workspaces", ".seat-staging")), []);
    const resumed = await seat.run(seatCommand({ epoch: 2, commandId: seatId + "-2" }));
    assert.equal(resumed.coordinate, witness.coordinate);
    assert.equal(new Set(seat.editorState.launches.values()).size, 1);
    assert.equal(seat.git.filter(call => call.args[0] === "clone").length, 1);
  } finally {
    await seat.cleanup();
  }
});

test("a symlinked workspace root is never traversed", async () => {
  const seat = await fixture();
  const outside = await mkdtemp(join(tmpdir(), "seat-outside-"));
  try {
    await symlink(outside, join(seat.home, "workspaces"));
    const witness = await seat.run();
    assert.equal(witness.refusal, "placement-divergent");
    assert.deepEqual(await readdir(outside), []);
    assert(!seat.git.some(call => call.args[0] === "clone"));
  } finally {
    await rm(outside, { recursive: true, force: true });
    await seat.cleanup();
  }
});

test("a placement that appears during staging is not overwritten", async () => {
  let seat: Awaited<ReturnType<typeof fixture>>;
  seat = await fixture({
    beforePlace: async () => {
      await mkdir(seat.placement, { recursive: true });
      await writeFile(join(seat.placement, "work.txt"), "member work");
    },
  });
  try {
    const witness = await seat.run();
    assert.equal(witness.refusal, "placement-divergent");
    assert.deepEqual(await readdir(seat.placement), ["work.txt"]);
    assert.deepEqual(await readdir(join(seat.home, "workspaces", ".seat-staging")), []);
  } finally {
    await seat.cleanup();
  }
});

test("editor not ready is named editor-unready", async () => {
  const seat = await fixture({ healthy: false });
  try {
    const witness = await seat.run();
    assert.deepEqual({ stage: witness.stage, refusal: witness.refusal }, { stage: "refused", refusal: "editor-unready" });
    assert(existsSync(seat.placement));
  } finally {
    await seat.cleanup();
  }
  const unmodelled = await fixture({ providers: [{ instanceId: "codex", enabled: false, status: "disabled", models: [{ slug: "gpt-5" }] }] });
  try {
    assert.equal((await unmodelled.run()).refusal, "editor-unready");
    assert.deepEqual(unmodelled.requests.map(request => request.tag), ["server.getConfig"]);
  } finally {
    await unmodelled.cleanup();
  }
});

test("model selection is read from the editor, never invented", () => {
  const ready = { instanceId: "claude", enabled: true, status: "ready", models: [{ slug: "legacy", isLegacy: true }, { slug: "sonnet" }] };
  const broken = { instanceId: "codex", enabled: true, status: "error", models: [{ slug: "gpt-5", isDefault: true }] };
  assert.deepEqual(chooseModelSelection({ providers: [broken, ready], settings: {} }), { instanceId: "claude", model: "sonnet" });
  assert.deepEqual(chooseModelSelection({ providers: [broken, ready], settings: { defaultModelSelection: { instanceId: "codex", model: "o3" } } }),
    { instanceId: "codex", model: "o3" });
  assert.deepEqual(chooseModelSelection({ providers: [ready], settings: { defaultModelSelection: { instanceId: "missing", model: "x" } } }),
    { instanceId: "claude", model: "sonnet" });
  assert.equal(chooseModelSelection({ providers: [{ ...ready, enabled: false }, { ...broken, models: [] }], settings: {} }), null);
  assert.equal(chooseModelSelection({ providers: [{ ...ready, status: "disabled" }] }), null);
});

test("seat commands are accepted only on the custodian lane and published only once witnessed", async () => {
  const key = generateEnvironmentKey();
  const testimony = new TestimonyState("boot", "0.1.13", key.publicKey);
  const accepted: string[] = [];
  const ctx = {
    testimony, now: () => now, seats: { accept: (command: SeatCommand) => { accepted.push(command.commandId); return null; } },
  } as unknown as CommandContext;
  const refused = await dispatch(seatCommand(), "realization", ctx);
  assert.deepEqual({ outcome: refused.outcome, detail: refused.detail }, { outcome: "refused", detail: "seat-command-lane-refused" });
  const ack = await dispatch(seatCommand(), "custodian", ctx);
  assert.deepEqual({ outcome: ack.outcome, detail: ack.detail, kind: ack.kind }, { outcome: "accepted", detail: null, kind: "workspace-seat" });
  assert.deepEqual(accepted, [seatId + "-1"]);
  const unavailable = await dispatch(seatCommand(), "custodian", { ...ctx, seats: undefined } as CommandContext);
  assert.equal(unavailable.detail, "workspace-seat-unavailable");

  assert(!Object.hasOwn(testimony.snapshot(now), "seats"));
  const witness: SeatWitness = { seatId, epoch: 1, stage: "materializing", at: new Date(now).toISOString(), coordinate: null, roots: [], refusal: null };
  testimony.witnessSeat(witness);
  testimony.witnessSeat({ ...witness, seatId: workspaceId });
  testimony.witnessSeat({ ...witness, stage: "refused", refusal: "editor-unready" });
  assert.deepEqual(testimony.snapshot(now).seats?.map(entry => [entry.seatId, entry.stage]), [[seatId, "refused"], [workspaceId, "materializing"]]);
});

test("a successor conduction on the retained disk re-proves the seat instead of replaying the old witness", async () => {
  const first = await fixture();
  try {
    const original = await first.run();
    assert.equal(original.stage, "seated");
    await writeFile(join(first.placement, "edit.txt"), "member edit");
    await writeFile(join(first.placement, ".fake-git.json"), JSON.stringify({ head: "d".repeat(40), origin: "https://github.com/acme/app.git" }));

    const successor = await fixture({ home: first.home, stateDir: first.stateDir, key: successorKey, editorState: first.editorState });
    assert.equal(successor.keeper.accept(seatCommand()), "seat-conduction-mismatch");
    await successor.keeper.settled();
    assert.deepEqual(successor.witnesses, []);

    const witness = await successor.run(seatCommand({ environmentPublicKey: successorKey }));
    assert.deepEqual(successor.witnesses.map(entry => entry.stage), ["conveying", "materializing", "seated"]);
    assert.equal(witness.coordinate, original.coordinate);
    assert.deepEqual(witness.roots, original.roots);
    assert(!successor.git.some(call => WRITES.has(call.args[0]) || WRITES.has(call.args[2])));
    assert(successor.git.some(call => call.args.includes("--verify")));
    assert.deepEqual(successor.requests.map(request => request.tag), ["server.getConfig", "orchestration.launchThread"]);
    assert.equal(new Set(first.editorState.launches.values()).size, 1);
    assert.equal(await readFile(join(first.placement, "edit.txt"), "utf8"), "member edit");
    assert.equal((await readSeatState(first.stateDir, seatId))?.conduction, successorKey);

    const replay = await successor.run(seatCommand({ environmentPublicKey: successorKey }));
    assert.deepEqual(replay, witness);
    assert.equal(successor.requests.length, 2);

    const lost = await fixture({ home: first.home, stateDir: first.stateDir, key: conductionKey, editorState: first.editorState, threadDeleted: true });
    const refused = await lost.run(seatCommand());
    assert.deepEqual({ stage: refused.stage, refusal: refused.refusal, coordinate: refused.coordinate },
      { stage: "refused", refusal: "editor-unready", coordinate: null });
    assert.equal(await readFile(join(first.placement, "edit.txt"), "utf8"), "member edit");
  } finally {
    await first.cleanup();
  }
});
