import { createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject } from "node:crypto";
import { openEnvelope, PAIRING_BOX_CONTEXT } from "../../../../ade-compositions/t3-code/supervisor/pairing/seal.ts";

export function createPairingKeypair(): { publicKeySpkiB64: string; privateKeyPkcs8B64: string } {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  const privateBytes = privateKey.export({ format: "der", type: "pkcs8" });
  try {
    return {
      publicKeySpkiB64: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
      privateKeyPkcs8B64: privateBytes.toString("base64"),
    };
  } finally {
    privateBytes.fill(0);
  }
}

function readKey(encoded: string): KeyObject {
  const key = Buffer.from(encoded, "base64");
  try {
    const result = createPrivateKey({ key, type: "pkcs8", format: "der" });
    if (result.asymmetricKeyType !== "x25519") throw new Error("pairing-key-invalid");
    return result;
  } finally {
    key.fill(0);
  }
}

export function pairingPublicKey(privateKeyPkcs8B64: string): string {
  return createPublicKey(readKey(privateKeyPkcs8B64)).export({ format: "der", type: "spki" }).toString("base64");
}

export function openPairing(sealedBytes: Uint8Array, privateKeyPkcs8B64: string, commandId: string): string {
  const envelope: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(sealedBytes));
  const plaintext = openEnvelope(envelope, readKey(privateKeyPkcs8B64), commandId, PAIRING_BOX_CONTEXT);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(plaintext);
  } finally {
    plaintext.fill(0);
  }
}
