#!/bin/sh
set -eu

# The first Compose startup stays alive while the worker builds its first graph.
# Resolve the symlink once so all lazy file reads use this exact release.
while [ ! -f /routing/data/active/data/.physical-duration-version ]; do
  sleep 5
done
motis_release=$(readlink -f /routing/data/active)
export MOTIS_TIMING_VERSION_FILE="$motis_release/input/import-version"
exec /bin/sh "$motis_release/entrypoint.sh" server --data "$motis_release/data"
