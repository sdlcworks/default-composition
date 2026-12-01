# T3 Code ADE composition

The default app runs the resident supervisor. At publication, run
`node --experimental-strip-types scripts/resolve-t3-pin.ts` from this directory
and commit the resulting `t3-pin.json` with the composition. Use `--version` to
select an exact stable release and `--check` to compare its published checksums
with the committed pin. The app exits with a named refusal until a release is
pinned.

Run `sh scripts/check-composition.sh` to check the task definition and app
selector through Nix evaluation. Adjust the CPU, memory and disk values in
`flake.nix` and `expected-sdlcTask.json` together when the operator sets the
machine shape. The platform translates these task constraints into the EC2
realization's constraints.

## Machine image and network prerequisites

- Use Linux with a systemd user manager, `loginctl enable-linger` support and an
  existing account with a home directory for `devbox_user` (default `devbox`).
  Supply `/usr/sbin/runuser`, `/usr/bin/systemctl` and
  `/usr/bin/loginctl`. The host systemctl must match the running user manager.
- Enable Nix flakes for the task runner. It evaluates the default app and
  realizes the closure before launch.
- Configure encrypted root storage and the EC2 hibernation agent as required
  by the EC2 realization.
- Grant the instance profile `s3:GetObject` and `s3:PutObject` on carriage
  objects and `s3:ListBucket` scoped to
  `${prefix}/relationships/*/runs/*`. The profile's scope is shared across
  runs under that prefix.
- Provide S3 access through a gateway endpoint or NAT and outbound access
  to model providers per policy. The Nix closure includes the T3 Code
  archive. Set `machine.associatePublicIpv4Address` to `false` and admit
  inbound traffic only from the broker security groups.

Example provider-relationship configuration:

```text
lifecycle.supervisorLane = {mode: "supervisor-lane", ackTimeoutMilliseconds: 30000}
lifecycle.pausedRetentionSeconds = <dormancy_retention_seconds>
machine.networkPosture = {mode: "private-brokered", permittedIngressSecurityGroupIds: [<broker sg>]}
attachedVolume = <machine-identity-keyed persistent volume policy>
```
