// sdlc:claim node:dev-machine-custodian
import assert from "node:assert/strict";
import { execFile as exec } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { promisify } from "node:util";
import { PlatformHttp } from "../src/adapters/platform-http.ts";
import { platformComposition, platformEntitlement } from "../src/adapters/platform-readback.ts";
import { PortRefusal, PortTransportFault } from "../src/ports.ts";
import { fakePlatform, rejection, success } from "./platform-server.ts";

const execFile = promisify(exec);
const scope = {
  organizationId: "customer-1", componentName: "dev machine", projectName: "origin", projectId: "project-id",
  witnessHorizonSeconds: 90,
};
const entitlementPath = "/organizations/customer-1/dev-environment/entitlement?component_name=dev+machine";
const policy = {
  realization: "aws-ec2/aws-ec2", composition_package: "composition-package-t3-code",
  composition_version_policy: "current", anchor: { project: "origin", branch: "main" },
  span_ceiling_seconds: 7200, recovery_grade: "disk-only", rest_horizon_seconds: 900,
  dormancy_retention_seconds: 86400, cognition_bindings: [],
};
const entitlement = {
  organization_id: "customer-1", component_name: "dev machine", revision_witness: "revision-2",
  standing: "offered", policy,
  members: [
    { principal_id: "approved", principal_kind: "member", standing: "approved", configuration: {
      cognition_standing: "provided", worktopic_ref: "PX-42",
    } },
    { principal_id: "requested", principal_kind: "member", standing: "requested" },
    { principal_id: "revoked", principal_kind: "member", standing: "revoked", allocation_observation: {
      revision_witness: "revision-1", observed_at: "2026-12-01T10:09:08Z",
    } },
  ],
};
const entitlementRead = { method: "GET", path: entitlementPath, response: success(entitlement) };

test("seats approved allocations and observed withdrawals from the operator entitlement read", async t => {
  const origin = await fakePlatform(t, [entitlementRead, entitlementRead, entitlementRead]);
  const { reader, withdrawalEvidence } = platformEntitlement(new PlatformHttp(origin, "operator-test"), scope);
  const [approved] = await reader.approvedAllocations();
  assert.equal(approved.principalId, "approved");
  assert.equal(approved.projectId, "project-id");
  assert.equal(approved.branchName, "main");
  assert.equal(approved.allocationId, "machine:customer-1:approved:PX-42");
  assert.equal(approved.offering.revisionWitness, "revision-2");
  assert.deepEqual(approved.configuration.power_policy, {
    span_ceiling_seconds: 7200, rest_horizon_seconds: 900, dormancy_retention_seconds: 86400, witness_horizon_seconds: 90,
  });
  assert.deepEqual(await reader.withdrawnPrincipals(), ["revoked"]);
  assert.deepEqual(JSON.parse(await withdrawalEvidence("revoked")), {
    organization_id: "customer-1", component_name: "dev machine", principal_id: "revoked",
    revision_witness: "revision-1", observed_at: "2026-12-01T10:09:08Z",
  });
});

test("maps named domain and identity refusals once and classifies actual transport faults as retryable", async t => {
  const request = { method: "GET", path: entitlementPath };
  const origin = await fakePlatform(t, [
    { ...request, status: 503, response: rejection("operator-service-undesignated") },
    { ...request, status: 403, response: rejection("identity_untrusted") },
    { ...request, status: 503, response: rejection("platform_unavailable") },
    { ...request, disconnect: true },
    entitlementRead,
  ]);
  const { reader } = platformEntitlement(new PlatformHttp(origin, "operator-test"), scope);
  await assert.rejects(reader.approvedAllocations(), { name: "PortRefusal", kind: "operator-service-undesignated", retryable: false });
  await assert.rejects(reader.approvedAllocations(), { name: "PortRefusal", kind: "identity_untrusted", retryable: false });
  await assert.rejects(reader.approvedAllocations(), { name: "PortTransportFault", status: 503, retryable: true });
  await assert.rejects(reader.approvedAllocations(), PortTransportFault);
  assert.equal((await reader.approvedAllocations()).length, 1);
});

test("refuses an unseated anchor and an approved entry without allocation evidence", async t => {
  const { anchor, ...unseated } = policy;
  const origin = await fakePlatform(t, [
    { ...entitlementRead, response: success({ ...entitlement, policy: unseated }) },
    { ...entitlementRead, response: success({ ...entitlement, members: [{
      principal_kind: "member", principal_id: "approved", standing: "approved",
    }] }) },
  ]);
  const { reader } = platformEntitlement(new PlatformHttp(origin, "operator-test"), scope);
  await assert.rejects(reader.approvedAllocations(), { name: "PortRefusal", kind: "anchor-underivable" });
  await assert.rejects(reader.approvedAllocations(), { name: "PortRefusal", kind: "entitlement-allocation-incomplete" });
});

test("resolves a designation and verifies its TAR meaning without forwarding the operator project secret", async t => {
  const directory = await mkdtemp(join(tmpdir(), "custodian-publication-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const certFile = join(directory, "cert.pem");
  const keyFile = join(directory, "key.pem");
  await execFile("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=127.0.0.1",
    "-addext", "subjectAltName=IP:127.0.0.1", "-out", certFile, "-keyout", keyFile,
  ]);
  const cert = await readFile(certFile, "utf8");
  const trust = getCACertificates("default");
  setDefaultCACertificates([...trust, cert]);
  t.after(() => setDefaultCACertificates(trust));

  const meaning = JSON.stringify({ entry_locus: "default", closure_identity: "closure-1", output_schema: {} });
  await writeFile(join(directory, ".sdlc-task-meaning.json"), meaning);
  const { stdout: archive } = await execFile("tar", [
    "--create", "--file=-", "--format=ustar", "--directory", directory, ".sdlc-task-meaning.json",
  ], { encoding: "buffer" });
  const seen: unknown[] = [];
  const publication = createServer({ cert, key: await readFile(keyFile) }, (request, response) => {
    seen.push([request.method, request.url, request.headers.authorization, request.headers["x-api-secret"]]);
    response.end(archive);
  });
  t.after(async () => {
    publication.close();
    publication.closeAllConnections();
    await once(publication, "close");
  });
  publication.listen(0, "127.0.0.1");
  await once(publication, "listening");
  const address = publication.address();
  assert.ok(address && typeof address === "object");
  const uri = "https://127.0.0.1:" + address.port + "/artifact.tar";
  const packageName = "composition-package-t3-code";
  const digest = createHash("sha256").update(archive).digest("hex");
  const path = "/releases/composition-package-t3-code/designation";
  const designated = {
    package: packageName, version: "release-1",
    composition: { artifact_identity: "artifact-1", uri, archive_sha256: digest },
  };
  const origin = await fakePlatform(t, [
    { method: "GET", path, response: success(designated) },
    { method: "GET", path, response: success(designated) },
    { method: "GET", path, response: success({
      ...designated, composition: { ...designated.composition, archive_sha256: "0".repeat(64) },
    }) },
    { method: "GET", path, status: 400, response: rejection("undesignated") },
  ]);
  const source = platformComposition(new PlatformHttp(origin, "operator-test"), packageName);
  const release = {
    releaseId: "composition-package-t3-code:release-1", snapshotDigest: digest, snapshotLocator: uri,
    definitionPath: "t3-code", closureIdentity: "closure-1",
  };
  assert.deepEqual(await source.current(), release);
  assert.deepEqual(await source.current(), release);
  await assert.rejects(source.current(), { name: "PortRefusal", kind: "composition-unresolvable" });
  await assert.rejects(source.current(), (error: unknown) => error instanceof PortRefusal && error.kind === "undesignated");
  assert.deepEqual(seen, [["GET", "/artifact.tar", undefined, undefined], ["GET", "/artifact.tar", undefined, undefined]]);
});
