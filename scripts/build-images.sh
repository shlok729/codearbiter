#!/bin/sh
# Builds every image that production runs. Needs only Docker.
# Usage: scripts/build-images.sh [TAG]
set -eu
cd "$(dirname "$0")/.."
tag=${1:-latest}

for target in api judge-worker web migrate; do
  docker build --target "$target" --tag "codearbiter/$target:$tag" .
done
for language in cpp java python; do
  docker build --tag "codearbiter/sandbox-$language:dev" \
    --file "docker/sandboxes/$language/Dockerfile" docker
done
