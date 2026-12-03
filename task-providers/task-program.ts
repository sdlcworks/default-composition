import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import type { TaskDefinitionRuntime } from "@sdlcworks/components/task";

const blockSize = 512;
const manifestPath = ".sdlc/task-content-manifest.json";

function sha256(value: Uint8Array | string): string {
  return createHash("sha256").update(value).digest("hex");
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(",")}}`;
  return JSON.stringify(value);
}

function safePath(value: string): string {
  if (value.startsWith("/") || value.split("/").some((part) => !part || part === "." || part === "..") || /[\x00-\x1f\\]/.test(value))
    throw new Error(`task-program-path-unsupported: ${value}`);
  return value;
}

function tarEntry(name: string, bytes: Uint8Array | null): Buffer[] {
  const directory = bytes === null;
  let headerName = directory ? `${name}/` : name;
  let prefix = "";
  if (Buffer.byteLength(headerName) > 100) {
    const split = [...name.matchAll(/\//g)].map((match) => match.index!).find((index) => Buffer.byteLength(name.slice(0, index)) <= 155 && Buffer.byteLength(name.slice(index + 1)) <= 100);
    if (split === undefined) throw new Error(`task-program-path-unsupported: ${name}`);
    prefix = name.slice(0, split);
    headerName = name.slice(split + 1);
  }
  const data = bytes === null ? Buffer.alloc(0) : Buffer.from(bytes);
  const header = Buffer.alloc(blockSize);
  const octal = (value: number, offset: number, length: number) => header.write(value.toString(8).padStart(length - 1, "0") + "\0", offset, length, "ascii");
  header.write(headerName, 0);
  octal(directory ? 0o755 : 0o644, 100, 8);
  octal(0, 108, 8); octal(0, 116, 8); octal(data.length, 124, 12); octal(0, 136, 12);
  header.fill(32, 148, 156);
  header.write(directory ? "5" : "0", 156);
  header.write("ustar\0", 257); header.write("00", 263); header.write(prefix, 345);
  header.write(header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  return [header, data, Buffer.alloc((blockSize - data.length % blockSize) % blockSize)];
}

export function taskProgramDelivery(definition: TaskDefinitionRuntime): { archive: Uint8Array; archiveSha256: string; treeSha256: string } {
  const files = new Map<string, Uint8Array>([
    ["flake.nix", Buffer.from(definition.program.flakeNix)],
    ["flake.lock", Buffer.from(definition.program.flakeLock)],
    ...definition.program.entryFiles.map(({ path, content }) => [safePath(path), Buffer.from(content)] as const),
  ]);
  if (files.size !== definition.program.entryFiles.length + 2) throw new Error("task-program-path-conflict");
  const directories = new Set<string>();
  for (const name of files.keys()) {
    const parts = name.split("/");
    for (let index = 1; index < parts.length; index += 1) directories.add(parts.slice(0, index).join("/"));
  }
  directories.add(".sdlc");
  const entries = [
    ...[...directories].map((path) => ({ path, type: "directory" as const, mode: 493, content_sha256: null, link_target: null })),
    ...[...files].map(([path, bytes]) => ({ path, type: "file" as const, mode: 420, content_sha256: sha256(bytes), link_target: null })),
  ].sort((left, right) => Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)));
  const manifest = Buffer.from(canonical({ version: 1, entries }));
  files.set(manifestPath, manifest);
  const members: Array<readonly [string, Uint8Array | null]> = [
    ...[...directories].map((name) => [name, null] as const),
    ...[...files].map(([name, bytes]) => [name, bytes] as const),
  ];
  members.sort(([left], [right]) => left.localeCompare(right));
  const archive = gzipSync(Buffer.concat([...members.flatMap(([name, bytes]) => tarEntry(name, bytes)), Buffer.alloc(blockSize * 2)]), { level: 9 });
  return { archive, archiveSha256: sha256(archive), treeSha256: sha256(manifest) };
}
