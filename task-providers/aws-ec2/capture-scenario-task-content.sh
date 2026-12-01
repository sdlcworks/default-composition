#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."
bun -e '
import { packageEc2Program } from "./task-providers/aws-ec2/delivery";
import { awsEc2ScenarioProgram, awsEc2ScenarioTaskContent } from "./task-providers/aws-ec2/scenario-task-content";

const { archiveSha256, treeSha256 } = packageEc2Program(awsEc2ScenarioProgram, 16_777_216);
if (process.argv.includes("--check") &&
    (archiveSha256 !== awsEc2ScenarioTaskContent.archiveSha256 || treeSha256 !== awsEc2ScenarioTaskContent.treeSha256))
  throw new Error("ec2-scenario-content-digest-mismatch");
console.log(JSON.stringify({ archiveSha256, treeSha256 }, null, 2));
' -- "$@"
