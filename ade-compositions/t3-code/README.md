# T3 Code ADE composition

The flake's default app runs the resident supervisor. To change the T3 Code
release, run the pin resolver from this directory and commit the resulting
`t3-pin.json` with the composition.

```sh
node --experimental-strip-types scripts/resolve-t3-pin.ts --version X.Y.Z
node --experimental-strip-types scripts/resolve-t3-pin.ts --check
```

Run `sh scripts/check-composition.sh` to check the task definition and app
selector through Nix evaluation. Adjust the CPU, memory and disk values in
`flake.nix` and `expected-sdlcTask.json` together when the operator sets the
machine shape. The platform translates these task constraints into the EC2
realization's constraints.

## Check workspace seating against the pinned T3 release

The seat test drives the real pinned `t3` executable and real git. Extract the
`t3-pin.json` archive for the host platform, check its digest, then run:

```sh
SEAT_PINNED_T3=/absolute/path/to/t3 node --test ade-compositions/t3-code/supervisor/seat-pinned-t3.test.ts
```

Without `SEAT_PINNED_T3` the test is skipped.

## Build the composition package

From the repository root, run the bundler with Node 22, Nix and GNU tar.

```sh
flock /tmp/heavy.lock nice -n 10 nix develop -f shell.nix --command /bin/bash --noprofile --norc -c \
  'node --experimental-strip-types ade-compositions/t3-code/scripts/build-composition.ts --out /absolute/output/directory'
```

The command prints the absolute paths and SHA-256 digests for both archives.
The `.tar.gz` contains `composition-manifest.json` and the program tree.
The QA composition reader takes the raw `.tar` with the bound task meaning.
For QA publication, upload the file at `platform_archive_path` as the
`portable` artifact and use `platform_archive_sha256` as its
`archive_sha256` attestation.

Both archives bind the same `tree_sha256` over `flake.nix`, `flake.lock`,
`t3-pin.json` and the published supervisor files. The package version is the
pinned release followed by the package revision, such as `0.1.13-r1`.
Increment the revision when publishing changed package contents for the
same T3 Code release.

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
