const SCHEMES = ["t3code://", "https://", "http://"];
const whitespace = (byte: number | undefined): boolean => byte === undefined || byte === 32 || (byte >= 9 && byte <= 13);

export class PairingOutputError extends Error {
  constructor() {
    super("pairing-output-unrecognised");
  }
}

export async function mintPairing(ttlSeconds: number, label: string, runT3: (args: string[]) => Promise<Buffer>): Promise<Buffer> {
  const stdout = await runT3(["pair", "--ttl", ttlSeconds + "s", "--label", label]);
  try {
    let first = stdout.length;
    let schemeLength = 0;
    for (const scheme of SCHEMES) {
      let offset = stdout.indexOf(scheme);
      while (offset !== -1 && whitespace(stdout[offset + scheme.length])) {
        offset = stdout.indexOf(scheme, offset + scheme.length);
      }
      if (offset !== -1 && offset < first) {
        first = offset;
        schemeLength = scheme.length;
      }
    }
    if (!schemeLength) throw new PairingOutputError();
    let end = first + schemeLength;
    while (!whitespace(stdout[end])) end++;
    return Buffer.from(stdout.subarray(first, end));
  } finally {
    stdout.fill(0);
  }
}
