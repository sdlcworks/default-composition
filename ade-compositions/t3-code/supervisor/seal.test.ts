// sdlc:claim node:ade-resident-supervisor
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { mintPairing } from "./pairing/mint.ts";
import { FACET_BOX_CONTEXT, PAIRING_BOX_CONTEXT, openEnvelope, sealPairing } from "./pairing/seal.ts";

test("pairing emits only an authenticated capsule bound to the recipient, command and context", async () => {
  const recipient = generateKeyPairSync("x25519");
  const wrong = generateKeyPairSync("x25519");
  const publicKey = recipient.publicKey.export({ format: "der", type: "spki" }).toString("base64");
  const link = "t3code://pair/one-time-fixture";
  const raw = Buffer.from("Open " + link + "\n");
  const minted = await mintPairing(31, "test device", async args => {
    assert.deepEqual(args, ["pair", "--ttl", "31s", "--label", "test device"]);
    return raw;
  });
  assert.equal(minted.toString(), link);
  assert(raw.every(byte => byte === 0));
  const commandId = "pairing-fixture";
  const capsule = Buffer.from(sealPairing(minted, publicKey, commandId));
  assert(!capsule.includes(link));
  const envelope = JSON.parse(capsule.toString());
  assert.equal(openEnvelope(envelope, recipient.privateKey, commandId, PAIRING_BOX_CONTEXT).toString(), link);
  assert.throws(() => openEnvelope(envelope, wrong.privateKey, commandId, PAIRING_BOX_CONTEXT));
  assert.throws(() => openEnvelope({ ...envelope, commandId: "rebound" }, recipient.privateKey, "rebound", PAIRING_BOX_CONTEXT));
  assert.throws(() => openEnvelope(envelope, recipient.privateKey, commandId, FACET_BOX_CONTEXT));
  await assert.rejects(mintPairing(31, "device", async () => Buffer.from("no link")), /pairing-output-unrecognised/);
});
