# Deploying with optional MOTIS routing

The base production Compose file runs Metro with routing disabled. From the
repository's `docker/` directory, run:

```sh
docker compose -f docker-compose.yml up -d
```

To enable journey planning, publish the updated application and
`metro-routing-worker` images and include the routing overlay:

```sh
docker compose -f docker-compose.yml -f docker-compose.routing.yml pull
docker compose -f docker-compose.yml -f docker-compose.routing.yml up -d
```

Use the same Compose project name and environment for both modes. The overlay
enables routing in the backend and adds MOTIS, the refresh worker and their
volumes. Continue using both files for updates while routing is enabled. Docker
handles the initial import using the routing worker.

On a host already running routing, stop the worker first so it can finish
shutting down. Remove the routing containers and apply the base stack:

```sh
docker compose -f docker-compose.yml -f docker-compose.routing.yml stop routing-worker
docker compose -f docker-compose.yml -f docker-compose.routing.yml rm -sf routing-worker motis routing-init
docker compose -f docker-compose.yml up -d
```

The named volumes retain the graph and refresh state for re-enabling routing.
The map hides its journey planner controls when routing is disabled.

Deploy a backend with the `org.yudi.metro.routing-rules=atomic-v1` image label before updating the worker. Journey planning is unavailable during initial import and may pause during cutover or recovery. Use a trusted worker image because it has access to the Docker socket.

## Default data and resources

The defaults allow 8 GiB for an import, 4 GiB for a candidate, 4 GiB for the
serving router and 4 GiB for the worker. Import and candidate run sequentially,
alongside the existing router/application/database. Size your Docker memory and
disk capacity accordingly; full regional resource usage must be checked on your
server. Focused routing validation does not establish statewide capacity.

The server entrypoint sets `MIMALLOC_PURGE_DELAY=200` (milliseconds) and
`MIMALLOC_ALLOW_THP=0` for the pinned binary. These settings reduce peak
memory at a small latency cost during concurrent searches. They apply only
to the server process, including candidate checks. Imports use the allocator's
defaults. To compare with the original settings on your host, set
`MIMALLOC_PURGE_DELAY=1000` and `MIMALLOC_ALLOW_THP=1` in the `motis` service
environment. This changes neither the host kernel settings nor the container
memory limit.

These settings can be changed in your existing Compose environment:

| Variable | Default | Purpose |
| --- | --- | --- |
| `MOTIS_WORKER_IMAGE` | published worker `latest` | Prefer a release tag/digest |
| `MOTIS_OSM_URL` | Geofabrik Sudeste PBF | HTTPS OSM source covering your service area |
| `MOTIS_OSM_MAX_AGE_HOURS` | `168` | Download cache age |
| `MOTIS_IMPORT_MEMORY` | `8g` | Importer limit |
| `MOTIS_CANDIDATE_MEMORY` | `4g` | Candidate limit |
| `MOTIS_SERVER_MEMORY` | `4g` | Serving router limit |
| `MOTIS_WORKER_MEMORY` | `4g` | Feed/OSM preparation limit |
| `MOTIS_REFRESH_AFTER_HOURS` | `24` | Refresh after graph age, on next search |
| `MOTIS_REFRESH_BEFORE_EXPIRY_HOURS` | `24` | Preferred schedule expiry threshold |
| `MOTIS_REFRESH_RETRY_MINUTES` | `60` | Failure/backoff interval |
| `MOTIS_RETAIN_RELEASES` | `3` | Retained releases, including rollback |
| `MOTIS_SMOKE_TESTS_JSON` | checked-in bus journey | Reviewed candidate checks |

After bootstrap, no journey traffic means no imports or timed retries. A search
after an idle period can return incomplete results until a requested refresh
finishes. Published schedule calendars are never extended to invent departures.

## Automatic preferred rail schedules

Publish the matching private image with the public update. Verify the running image contains the reviewed mapping. A failed export preserves the current graph, so monitor expiry. Review station, coordinate and route changes privately before releasing them.

Optional application settings remain available:

- `MOTIS_PREFERRED_RAIL_ENABLED=false` explicitly selects public-only routing.
- `MOTIS_RAIL_MAPPING_JSON` overrides the bundled map with reviewed JSON.
- `MOTIS_RAIL_MAPPING_FILE` can point at a Docker-mounted config/secret. Set it on
  the worker in a custom Compose deployment. Use only one mapping override.
- `MOTIS_HOLIDAYS=2026-12-25,2027-01-01` supplies optional holiday dates.

## Operations and remaining checklist

```sh
docker compose logs --tail 100 routing-worker
docker compose exec routing-worker bun tools/routing/compose-worker.ts status
# Explicit refresh, including during backoff:
docker compose exec routing-worker bun tools/routing/compose-worker.ts refresh
# Restore the previous routing release:
docker compose exec routing-worker bun tools/routing/compose-worker.ts rollback
```

A manual rollback pauses automatic imports until a successful explicit
`refresh` or a change to the import fingerprint (such as a new private image
or reviewed mapping). Monitor schedule expiry while paused.

- [ ] Publish the updated images, then deploy through your existing Compose flow.
- [ ] Check capacity and optional settings above; use a reviewed smoke suite
  representative of the area you serve.
- [ ] After the first import, verify real bus, rail and mixed journeys in production.
- [ ] Monitor `routing-worker` health/logs and free disk space. Back up routing
  volumes; private worker state can contain deployment environment data.
- [ ] When the rail catalog changes, review and release its mapping in the private
  image. Keep any optional holiday overrides current.
- [ ] If you previously installed the superseded systemd worker yourself, disable
  its timer/path and let any running job finish before switching to Compose.

Keep the project/volume names stable and do not run `docker compose down -v`
during normal updates. Routing rollback covers the graph/rules/router image;
application releases and database migrations follow your normal deployment
process. The separate legacy station-photo reassignment remains a release data
step described in `tools/station-images/README.md`.
