import { packageEc2Program } from "./delivery";

export const awsEc2ScenarioProgram = {
  flakeNix: `{
  outputs = { self }: {
    apps.x86_64-linux.scenario = { type = "app"; program = "${"${self}"}/scenario.sh"; };
    apps.aarch64-linux = self.apps.x86_64-linux;
  };
}`,
  flakeLock: `{"nodes":{"root":{"inputs":{}}},"root":"root","version":7}`,
  entryFiles: [{ path: "scenario.sh", content: "#!/bin/sh\nprintf '%s\\n' '{\"scenario\":\"aws-ec2\"}' > \"$SDLC_TASK_OUTPUT_PATH\"\n" }],
};

const { archiveSha256, treeSha256 } = packageEc2Program(awsEc2ScenarioProgram, 16_777_216);

export const awsEc2ScenarioTaskContent = {
  entry: "scenario",
  files: {
    "flake.nix": awsEc2ScenarioProgram.flakeNix,
    "flake.lock": awsEc2ScenarioProgram.flakeLock,
    "scenario.sh": awsEc2ScenarioProgram.entryFiles[0]!.content,
  },
  archiveSha256,
  treeSha256,
} as const;
