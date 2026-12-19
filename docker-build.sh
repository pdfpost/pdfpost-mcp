#!/usr/bin/env bash
set -euo pipefail

PROJ_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
DEFAULT_NAME=$(basename "$PROJ_DIR")
CONTAINER_PORT=3001

usage() {
    cat <<EOF
Usage: $(basename "$0") [image-name] [tag] [docker build args...]

  image-name   default: ${DEFAULT_NAME}
  tag          default: v0.1

Builds the PDFPost MCP server image. Runtime configuration (API base URL,
public URL, artifact secret, CORS origins) is passed with \`docker run -e\`;
the PDFPost API key is supplied per MCP request by clients, never baked into
the image.

Examples:
  ./$(basename "$0")
  ./$(basename "$0") myregistry/pdfpost-mcp v0.2 --no-cache
EOF
}

if [ "${1:-}" = "-h" ] || [ "${1:-}" = "--help" ]; then
    usage
    exit 0
fi

IMAGE_NAME=$DEFAULT_NAME
IMAGE_TAG=v0.1
args=("$@")
if [ ${#args[@]} -gt 0 ] && [[ ${args[0]} != -* ]]; then
    IMAGE_NAME=${args[0]}
    args=("${args[@]:1}")
fi
if [ ${#args[@]} -gt 0 ] && [[ ${args[0]} != -* ]]; then
    IMAGE_TAG=${args[0]}
    args=("${args[@]:1}")
fi

if [ ! -f "$PROJ_DIR/Dockerfile" ]; then
    echo "error: missing $PROJ_DIR/Dockerfile" >&2
    exit 1
fi

if [ ! -f "$PROJ_DIR/package-lock.json" ]; then
    echo "error: missing $PROJ_DIR/package-lock.json (npm ci requires it)" >&2
    exit 1
fi

if ! command -v docker >/dev/null 2>&1; then
    echo "error: docker is not installed or not on PATH" >&2
    exit 1
fi

if ! [[ "$IMAGE_NAME" =~ ^[a-z0-9]+([._/-][a-z0-9]+)*$ ]]; then
    echo "error: invalid image name '$IMAGE_NAME' (lowercase, e.g. ${DEFAULT_NAME})" >&2
    exit 1
fi

if ! [[ "$IMAGE_TAG" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]]; then
    echo "error: invalid tag '$IMAGE_TAG'" >&2
    exit 1
fi

if ! docker buildx version >/dev/null 2>&1; then
    echo "note: docker buildx unavailable, falling back to the legacy builder" >&2
    export DOCKER_BUILDKIT=0
fi

echo "==> building $IMAGE_NAME:$IMAGE_TAG"
docker build \
    -f "$PROJ_DIR/Dockerfile" \
    -t "$IMAGE_NAME:$IMAGE_TAG" \
    "${args[@]}" \
    "$PROJ_DIR"

echo "==> built $IMAGE_NAME:$IMAGE_TAG"
echo "Run:"
echo "  docker run --rm -p ${CONTAINER_PORT}:${CONTAINER_PORT} \\"
echo "    -e PDFPOST_API_BASE_URL=https://api.pdfpost.app/api/v1 \\"
echo "    -e PDFPOST_MCP_PUBLIC_URL=https://mcp.example.com \\"
echo "    -e PDFPOST_MCP_ARTIFACT_SECRET=\$(openssl rand -hex 32) \\"
echo "    $IMAGE_NAME:$IMAGE_TAG"
