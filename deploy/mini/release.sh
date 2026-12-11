#!/usr/bin/env bash
set -euo pipefail
umask 077

root=$(cd -- "$(dirname -- "$0")" && pwd -P)
repo="$root/repo.git"
transaction="$root/transaction"
inventory="$transaction/instances"
exec 9>"$root/release.lock"
flock -n 9 || exit 0

compose() { docker compose -p "$2" -f "$1" up -d --no-build --pull never; }
inspect() { docker inspect --format "$2" "$1"; }
probe() { timeout 60 docker exec -i "$1" node - < "$root/check-tunnel.cjs"; }

discover_instances() {
  local names container entrypoint details project config state extra
  names=$(docker ps --format '{{.Names}}' | LC_ALL=C sort) || return 1
  while read -r container; do
    [[ "$container" = meuhedet* ]] || continue
    entrypoint=$(inspect "$container" '{{range .Config.Entrypoint}}{{println .}}{{end}}') || return 1
    grep -Fxq '/opt/run-larisa-tunnel' <<< "$entrypoint" || continue
    details=$(inspect "$container" '{{index .Config.Labels "com.docker.compose.project"}} {{index .Config.Labels "com.docker.compose.project.config_files"}} {{range .Mounts}}{{if eq .Destination "/state"}}{{.Source}}{{end}}{{end}}') || return 1
    read -r project config state extra <<< "$details"
    if [[ -z "$project" || "$config" != /* || "$config" = *,* || "$state" != /* || -n "$extra" || ! -f "$config" ]]; then
      printf 'Invalid Compose or session configuration for %s\n' "$container" >&2
      return 1
    fi
    printf '%s %s %s %s\n' "$container" "$project" "$config" "$state"
  done <<< "$names"
  return 0
}

if [[ "${1:-}" = --list-instances ]]; then
  discover_instances
  exit
fi

ready() {
  for attempt in $(seq 1 16); do
    if docker exec "$1" node -e '
      const req = require("node:http").get(
        { socketPath: "/run/tunnel/health.sock", path: "/readyz", timeout: 1500 },
        res => { res.resume(); process.exitCode = res.statusCode === 200 ? 0 : 1; }
      );
      req.on("error", () => { process.exitCode = 1; });
      req.on("timeout", () => req.destroy());
    ' 2>/dev/null; then return 0; fi
    sleep 1
  done
  return 1
}

restore() {
  local container project config state backup candidate failed=0
  [[ -f "$inventory" ]] || return 0
  while read -r container project config state; do
    backup="$transaction/$container.compose"
    [[ -f "$backup" ]] || continue
    if candidate=$(mktemp "$config.rollback.XXXXXXXX") &&
       cp -p "$backup" "$candidate" && mv -- "$candidate" "$config" &&
       compose "$config" "$project" && ready "$container"; then
      rm -- "$backup"
      printf 'Restored %s\n' "$container"
    else
      failed=1
      printf 'Rollback still pending for %s\n' "$container" >&2
    fi
  done < "$inventory"
  return "$failed"
}

finish_transaction() {
  if [[ -f "$transaction/result" ]]; then
    while read -r container project config state; do
      if [[ -f "$transaction/$container.refresh" ]]; then
        cp "$transaction/$container.refresh" "$root/$container.refresh.tmp" &&
          mv "$root/$container.refresh.tmp" "$root/$container.refresh" || return 1
      fi
    done < "$inventory"
    cp "$transaction/result" "$root/last-release.tmp" &&
      mv "$root/last-release.tmp" "$root/last-release" || return 1
  else
    restore || return 1
  fi
  rm -r -- "$transaction"
}

# Finish or recover any rollout interrupted by a restart before reading new tags.
[[ ! -d "$transaction" ]] || finish_transaction
refs=$(git --git-dir="$repo" ls-remote --refs --tags origin 'refs/tags/mini-v*')
latest=$(printf '%s\n' "$refs" |
  awk '$2 ~ /^refs\/tags\/mini-v[0-9]{8}\.[1-9][0-9]*$/' |
  sort -k2,2V | tail -n 1)
[[ -n "$latest" ]] || exit 0
read -r object_id ref <<< "$latest"
tag="${ref#refs/tags/}"
if [[ -f "$root/last-attempt" ]]; then
  read -r previous_tag previous_object < "$root/last-attempt"
  if [[ "$tag" = "$previous_tag" ]]; then
    [[ "$object_id" = "$previous_object" ]] || { printf 'Release tag moved: %s\n' "$tag" >&2; exit 1; }
    exit 0
  fi
  [[ "$(printf '%s\n' "$previous_tag" "$tag" | sort -V | tail -n 1)" = "$tag" ]] || exit 0
fi

git --git-dir="$repo" fetch --no-tags origin \
  '+refs/heads/main:refs/remotes/origin/main' "+$ref:refs/meuhedet/release"
[[ "$(git --git-dir="$repo" rev-parse refs/meuhedet/release)" = "$object_id" ]]
revision=$(git --git-dir="$repo" rev-parse 'refs/meuhedet/release^{commit}')
git --git-dir="$repo" merge-base --is-ancestor "$revision" refs/remotes/origin/main
image="meuhedet-health:$revision"
mkdir -- "$transaction"
trap 'status=$?; finish_transaction || status=1; exit "$status"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

discover_instances > "$transaction/instances.tmp"
if [[ ! -s "$transaction/instances.tmp" ]]; then
  printf 'No running Meuhedet tunnel containers found.\n' >&2
  exit 1
fi
awk 'configs[$3]++ || states[$4]++ {exit 1}' "$transaction/instances.tmp" || {
  printf 'Meuhedet instances must have separate Compose files and session directories.\n' >&2
  exit 1
}
mv "$transaction/instances.tmp" "$inventory"

printf '%s %s\n' "$tag" "$object_id" > "$transaction/attempt"
mv "$transaction/attempt" "$root/last-attempt"
printf '%s Deploying %s (%s)\n' "$(date -Is)" "$tag" "$revision"

git --git-dir="$repo" archive -o "$transaction/build.tar" "$revision"
for target in check-node22 check-node-floor; do
  docker build -f deploy/mini/Dockerfile --target "$target" - < "$transaction/build.tar"
done
docker build -f deploy/mini/Dockerfile --build-arg "REVISION=$revision" -t "$image" - < "$transaction/build.tar"
[[ "$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image")" = "$revision" ]]

# Preflight all existing instances before changing the first Compose file.
while read -r container project config state; do
  [[ "$(inspect "$container" '{{index .Config.Labels "com.docker.compose.project"}}')" = "$project" ]]
  [[ "$(inspect "$container" '{{index .Config.Labels "com.docker.compose.project.config_files"}}')" = "$config" ]]
  [[ "$(inspect "$container" '{{range .Mounts}}{{if eq .Destination "/state"}}{{.Source}}{{end}}{{end}}')" = "$state" ]]
  old_image=$(inspect "$container" '{{.Config.Image}}')
  [[ "$(docker compose -p "$project" -f "$config" config --images)" = "$old_image" ]]
  printf '%s\n' "$old_image" > "$transaction/$container.image"
  ready "$container"
  probe "$container" > "$transaction/$container.catalog"
done < "$inventory"

printf '%s %s\n' "$tag" "$revision" > "$transaction/report"
while read -r container project config state; do
  old_image=$(< "$transaction/$container.image")
  if [[ "$old_image" != "$image" ]]; then
    candidate=$(mktemp "$config.candidate.XXXXXXXX")
    python3 - "$config" "$candidate" "$old_image" "$image" <<'PY'
import sys
from pathlib import Path

config, candidate, old, new = sys.argv[1:]
source = Path(config).read_text()
assert source.count(old) == 1
Path(candidate).write_text(source.replace(old, new))
PY
    docker compose -p "$project" -f "$candidate" config --quiet
    cp -p "$config" "$transaction/$container.compose"
    mv -- "$candidate" "$config"
    compose "$config" "$project"
    ready "$container"
  fi
  [[ "$(inspect "$container" '{{.Config.Image}}')" = "$image" ]]
  [[ "$(inspect "$container" '{{len .HostConfig.PortBindings}}')" = 0 ]]
  [[ "$(inspect "$container" '{{range .Mounts}}{{if eq .Destination "/state"}}{{.Source}}{{end}}{{end}}')" = "$state" ]]
  probe "$container" > "$transaction/updated.catalog"
  if cmp -s "$transaction/$container.catalog" "$transaction/updated.catalog"; then
    printf '%s ready, plugin metadata unchanged\n' "$container" >> "$transaction/report"
  else
    printf '%s ready, Refresh tools in ChatGPT\n' "$container" >> "$transaction/report"
    printf '%s %s\n' "$tag" "$revision" > "$transaction/$container.refresh"
  fi
done < "$inventory"

mv "$transaction/report" "$transaction/result"
cat "$transaction/result"
