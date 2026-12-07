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
