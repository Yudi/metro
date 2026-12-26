#!/bin/sh
set -eu

motis_binary=${MOTIS_BINARY:-/motis}
motis_revision_file=${MOTIS_TIMING_VERSION_FILE:-/usr/local/share/motis/timing-version}
motis_data_dir=
if [ "${1:-}" = server ]; then
  case "${2:-}" in
    ""|-*) ;;
    *)
      # MOTIS requires --data; it silently ignores a positional directory.
      motis_positional_data=$2
      shift 2
      set -- server --data "$motis_positional_data" "$@"
      ;;
  esac
fi
motis_next_is_data=false
for motis_arg do
  if [ "$motis_next_is_data" = true ]; then
    motis_data_dir=$motis_arg
    motis_next_is_data=false
  else
    case "$motis_arg" in
      --data|-d) motis_next_is_data=true ;;
      --data=*) motis_data_dir=${motis_arg#--data=} ;;
    esac
  fi
done
if [ -z "$motis_data_dir" ] || [ "$motis_next_is_data" = true ]; then
  echo 'Pass an explicit --data directory for the version-checked routing graph.' >&2
  exit 1
fi

motis_revision=$(cat "$motis_revision_file")
expected_binary_version=$(sed -n 's/^MOTIS_BINARY_VERSION=//p' "$motis_revision_file")
if [ -n "$expected_binary_version" ]; then
  actual_binary_version=$("$motis_binary" --version)
  if [ "$actual_binary_version" != "$expected_binary_version" ]; then
    echo 'The routing binary does not match the pinned import version.' >&2
    exit 1
  fi
fi
motis_complete="$motis_data_dir/.physical-duration-version"
motis_pending="$motis_data_dir/.physical-duration-import"

motis_matches_revision() {
  [ -f "$1" ] && [ "$(cat "$1")" = "$motis_revision" ]
}

if [ "${1:-}" = import ]; then
  if [ -n "${MOTIS_INPUT_VERSION_FILE:-}" ]; then
    if [ ! -f "$MOTIS_INPUT_VERSION_FILE" ] || [ "$(cat "$MOTIS_INPUT_VERSION_FILE")" != official-inputs-v1 ]; then
      echo 'Prepare the OSM and GTFS inputs for the pinned official image before importing.' >&2
      exit 1
    fi
  fi
  mkdir -p "$motis_data_dir"
  # Reuse only caches created by this timing implementation. Keep legacy data
  # intact; a separate directory permits validation and rollback.
  if ! motis_matches_revision "$motis_complete" && ! motis_matches_revision "$motis_pending"; then
    if [ -n "$(find "$motis_data_dir" -mindepth 1 -maxdepth 1 ! -name .gitkeep -print -quit)" ]; then
      echo 'Select a new MOTIS_DATA_DIR for this import; existing unverified routing data was preserved.' >&2
      exit 1
    fi
  fi
  umask 022
  printf '%s\n' "$motis_revision" > "$motis_pending"
  "$motis_binary" "$@"
  printf '%s\n' "$motis_revision" > "$motis_complete"
  rm -f "$motis_pending"
else
  if ! motis_matches_revision "$motis_complete" || [ -f "$motis_pending" ]; then
    echo 'Routing data needs a completed import with the matching image and preprocessing version.' >&2
    exit 1
  fi
  if [ "${1:-}" = server ]; then
    # The pinned binary uses mimalloc. Reclaim temporary route buffers between
    # bursts without paying for an immediate purge after every allocation.
    export MIMALLOC_PURGE_DELAY="${MIMALLOC_PURGE_DELAY:-200}"
    export MIMALLOC_ALLOW_THP="${MIMALLOC_ALLOW_THP:-0}"
  fi
  exec "$motis_binary" "$@"
fi
