# Run Meuhedet on a Linux host over stdio

Build from a reviewed commit. Docker runs the repository checks without network access before producing the runtime image.

```sh
revision=$(git rev-parse HEAD)
image=meuhedet-health:$revision
docker build -f deploy/mini/Dockerfile --build-arg REVISION="$revision" -t "$image" .
```

Put `compose.yaml` and the executable `meuhedet` launcher in a dedicated directory owned by the host account. Set `MEUHEDET_IMAGE` in that directory's `.env` to the image tag from the build. Create a mode `0700` `state` directory owned by UID 1000, the runtime image's `node` user. Keep this directory out of source control and shared backups. It stores the portal session cookie in a mode `0600` file.

```sh
./meuhedet status
./meuhedet login
./meuhedet mcp
```

Run `login` in a private interactive terminal on the host, such as `ssh -t mini /path/to/meuhedet login`. The prompts suppress echo. For stdio clients use `ssh -T mini /path/to/meuhedet mcp`. The launcher starts a container on demand and uses a file lock to serialize access. Stop a connected MCP client before signing in again. `logout` clears the saved local session. Portal-side revocation is separate.

The runtime publishes no ports. It runs as a non-root user, has a read-only root filesystem, and mounts only its writable session directory. Docker's log driver is disabled because attached stdout can contain medical information. Any client ingesting stdout receives the returned medical data. Give access to this command only to the account holder and the selected client.

The launcher always starts `mcp --read-only`. This exposes the public doctor directory, available slots, upcoming appointments, lab summaries and supported lab measurements, referral summaries, prescription history, and online doctor correspondence. It omits hidden lab items, attachments, and other fields outside the explicit tool projections. Some clinical documents are shown only on the portal. See [MCP modes](../../docs/MCP.md).

## Private ChatGPT connections

Use `run-larisa-tunnel` for a dedicated instance with its own tunnel and session directory. It enables booking, rescheduling, cancellation, and their confirmation cards by default. Set an individual `MEUHEDET_HTTP_BOOKING`, `MEUHEDET_HTTP_RESCHEDULE`, `MEUHEDET_HTTP_CANCELLATION`, or `MEUHEDET_HTTP_APPOINTMENT_CARDS` variable to `0` to opt out.

Enter **Meuhedet** as the app name in ChatGPT when creating the connection. The name is saved in the ChatGPT workspace and can be edited in the plugin settings.

## Automatic releases for private HTTP instances

On a host that already runs the private tunnel containers, install `release.sh` and `check-tunnel.cjs` in a private release directory. Give its bare Git checkout `repo.git` read-only access to the source repository, with that repository configured as `origin`. Each release discovers running containers whose names start with `meuhedet` and whose entrypoint includes `/opt/run-larisa-tunnel`. Give each instance its own Compose file and `/state` mount. Run `release.sh --list-instances` to see which containers will be included.

Schedule `release.sh` with the Docker owner's cron. Push a tag such as `mini-v20261211.1` for a commit on private `main`. Use the date and a positive sequence number and increase the version for each release. The host runs the Node.js 22 checks, the packaged CLI smoke test on the minimum Node.js version, and the tests in the runtime image build. It starts each instance with the resulting image and verifies its tunnel and MCP catalog before moving on. If a rollout fails, it restores the previous Compose files and containers. A failed tag stays recorded in `last-attempt`; use a new tag after correcting the failure.

Read `last-release` for the last successful rollout. A file named `<container>.refresh` records the latest release that changed the tools, instructions, or card resources for that instance. Remove that notice after refreshing the corresponding plugin in ChatGPT. GitHub Actions checks remain available for manual runs.
