const RECORD = Buffer.from("Pairing URL: ");
const PAIR_FRAGMENT = Buffer.from("/pair#token=");
const ORIGIN = /^https?:\/\/(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/;
const MIN_PAIRING_TOKEN_BYTES = 16;
const MAX_PAIRING_TOKEN_BYTES = 1024;

const tokenByte = (byte: number): boolean =>
  (byte >= 48 && byte <= 57) || (byte >= 65 && byte <= 90) || (byte >= 97 && byte <= 122) ||
  byte === 45 || byte === 46 || byte === 95 || byte === 126;

export class PairingOutputError extends Error {
  constructor() {
    super("pairing-output-unrecognised");
  }
}

function pairingRecord(stdout: Buffer): Buffer {
  let start = -1;
  for (let offset = stdout.indexOf(RECORD); offset !== -1; offset = stdout.indexOf(RECORD, offset + 1)) {
    if (offset !== 0 && stdout[offset - 1] !== 10) continue;
    if (start !== -1) throw new PairingOutputError();
    start = offset + RECORD.length;
  }
  if (start === -1) throw new PairingOutputError();
  let end = stdout.indexOf(10, start);
  if (end === -1) end = stdout.length;
  if (end > start && stdout[end - 1] === 13) end--;
  const marker = stdout.indexOf(PAIR_FRAGMENT, start);
  if (marker === -1 || marker >= end) throw new PairingOutputError();
  if (!ORIGIN.test(stdout.subarray(start, marker).toString("latin1"))) throw new PairingOutputError();
  const token = marker + PAIR_FRAGMENT.length;
  if (end - token < MIN_PAIRING_TOKEN_BYTES || end - token > MAX_PAIRING_TOKEN_BYTES) throw new PairingOutputError();
  for (let index = token; index < end; index++) {
    if (!tokenByte(stdout[index])) throw new PairingOutputError();
  }
  return Buffer.from(stdout.subarray(start, end));
}

export async function mintPairing(ttlSeconds: number, label: string, runT3: (args: string[]) => Promise<Buffer>): Promise<Buffer> {
  const stdout = await runT3(["pair", "--ttl", ttlSeconds + "s", "--label", label]);
  try {
    return pairingRecord(stdout);
  } finally {
    stdout.fill(0);
  }
}
