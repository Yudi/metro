# MOTIS routing service

For production deployment, refresh and rollback, use the [host checklist](HOST-SETUP.md).
For local imports use the [pinned image](image.env) and [reviewed inputs](../../tools/routing/README.md).

The host input directory, selected by `MOTIS_INPUT_DIR`, must contain:

- `sao-paulo.osm.pbf`
- `routing/manifest.json`
- `routing/feeds/sptrans/`
- `routing/feeds/artesp/`
- `routing/feeds/preferred/` when the approved rail schedule is prepared
- `routing/transfer-rules.json`
- `sao-paulo.osm.metadata.json` and `import-version`, written by preparation

```bash
export MOTIS_INPUT_DIR="/absolute/path/to/motis-input"
bun run docker/motis/generate-config.ts --input-root "$MOTIS_INPUT_DIR"
```

If you override a dataset tag, update `MOTIS_ESTIMATED_FEED_TAGS` with the exact case-sensitive tags for estimated schedules and reload the backend. Check source precision on every feed change.

## Manual development import

Plain `up` on the development Compose file starts only the non-routing services.
Targeting `motis` explicitly starts it on demand. Local journey planning
defaults to disabled. Set `ROUTING_ENABLED=true` only when testing with MOTIS.

Prepare OSM and feed directories before generating the config. Keep originals:

```sh
python3 tools/routing/routing-inputs.py osm --source /data/original.osm.pbf --out "$MOTIS_INPUT_DIR/sao-paulo.osm.pbf"
bun tools/routing/prepare-gtfs.ts --public sptrans=/data/sptrans --public artesp=/data/artesp --out "$MOTIS_INPUT_DIR/routing"
bun docker/motis/generate-config.ts --input-root "$MOTIS_INPUT_DIR"
export MOTIS_DATA_DIR=/absolute/path/to/new-graph
docker compose -f docker/docker-compose.dev.yml --profile routing-import run --rm motis-import
docker compose -f docker/docker-compose.dev.yml up -d --no-deps motis
```

Use a fresh data directory for each import. Never replace a graph being served.
For a host-run backend, set `MOTIS_TRANSFER_RULES_PATH` to the prepared `routing/transfer-rules.json`. When migrating from per-release mounts, reconfigure the backend to use the stable rules directory.

## Compatibility validation

Before changing the [image pin](image.env) or input preparation version, replay the live suite on a fresh candidate import. Verify pedestrian connectivity around entrances, fare gates and platforms against actual station paths. Vehicle stop positions cannot establish pedestrian access. Confirm producer compatibility with static trip and stop IDs before enabling a realtime feed.

Run the opt-in backend integration suite against the imported router without
starting another application backend:

```bash
MOTIS_LIVE_TEST_URL=http://127.0.0.1:8080 \
MOTIS_LIVE_TRANSFER_RULES_PATH="$PWD/docker/motis/input/routing/transfer-rules.json" \
MOTIS_LIVE_REPORT_PATH="$PWD/docker/motis/input/route-verification.json" \
bunx nx test metro-backend --runInBand --skip-nx-cache --testPathPatterns=routing.live
```

For archived graphs, set `MOTIS_LIVE_DEPARTURE_TIME` to an ISO timestamp
with an offset inside the imported week. This sets a repeatable departure
for cases that normally use the current time. Cases with fixed departures
keep their original times. The report records elapsed milliseconds and
uncompressed plan JSON bytes for each journey. To check the planner UI,
pass the generated report path as `ROUTING_LIVE_REPLAY_PATH` when running
`journey-planner.component.spec.ts`.

When a preferred rail feed is imported, add
`MOTIS_LIVE_REQUIRE_PREFERRED=1` to require the rail scenarios to use it and
retain their estimated intermediate-time labels.
