#!/usr/bin/env bash
# Starts an image the way the README does, waits until it answers, and stops it.
#   bash test/container.sh IMAGE
set -euo pipefail
image=$1 name=labber-test-$$
clean() { docker rm -fv "$name" >/dev/null 2>&1 || true; docker volume rm "$name" >/dev/null 2>&1 || true; }
trap clean EXIT
docker run -d --name "$name" --read-only --tmpfs /tmp --cap-drop ALL -v "$name:/labs" \
	-e SESSION_SECRET="$(head -c 32 /dev/urandom | base64)" "$image" >/dev/null
for _ in $(seq 30); do
	if docker exec "$name" node healthcheck.js >/dev/null 2>&1; then ready=1 && break; fi
	sleep 1
done
[ "${ready:-}" ] || { docker logs "$name" && echo "it does not answer" >&2 && exit 1; }
SECONDS=0
docker stop "$name" >/dev/null
code=$(docker inspect -f '{{.State.ExitCode}}' "$name")
[ "$code" = 0 ] && [ "$SECONDS" -lt 5 ] || { docker logs "$name" && echo "it stopped after ${SECONDS}s with code $code" >&2 && exit 1; }
echo "ok: it answers, and stops in ${SECONDS}s"
