#!/usr/bin/env bash
# Build, tag and publish the 4 LibraTrack images to a container registry.
# Usage:  ./scripts/publish.sh <registry-user> [tag] [registry]
#   ./scripts/publish.sh johndoe 1.0.0             -> docker.io/johndoe/<service>:1.0.0
#   ./scripts/publish.sh johndoe 1.0.0 ghcr.io     -> ghcr.io/johndoe/<service>:1.0.0
set -euo pipefail
USER_NS=${1:?registry user/namespace required}
TAG=${2:-1.0.0}
REGISTRY=${3:-docker.io}
cd "$(dirname "$0")/../microservices"

echo "Logging in to $REGISTRY as $USER_NS"
docker login "$REGISTRY" -u "$USER_NS"

for svc in auth-service catalog-service loan-service web-ui; do
  img="$REGISTRY/$USER_NS/$svc"
  echo "==> $img:$TAG"
  docker build -t "$img:$TAG" -t "$img:latest" "./$svc"
  docker push "$img:$TAG"
  docker push "$img:latest"
done
echo "Published. Pull with e.g.: docker pull $REGISTRY/$USER_NS/web-ui:$TAG"
