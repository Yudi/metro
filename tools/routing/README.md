# Routing feed preparation

## Published public sources

- SPTrans publishes its developer GTFS archive at
  [the official download endpoint](https://www.sptrans.com.br/umbraco/Surface/PerfilDesenvolvedor/BaixarGTFS?memberName=sptrans).
  The backend importer uses the same URL in `GTFSConfig.SPTRANS_GTFS_URL`.
- ARTESP publishes its feed through the
  [GTFS CKAN package](https://dadosabertos.artesp.sp.gov.br/api/3/action/package_show?id=gtfs).
  The importer resolves the current `GTFS-ARTESP` ZIP resource from package
  metadata; the [dataset page](https://dadosabertos.artesp.sp.gov.br/en/dataset/gtfs)
  describes the published schedule semantics.

Check the downloaded snapshot metadata in `MOTIS_INPUT_DIR/source-metadata/gtfs-inputs.json` on each refresh. Review calendar coverage, active trips and interpolation before assigning estimated feed tags.

## Prepare feeds

Choose a new output directory. This example prepares public feeds only.

```sh
bun tools/routing/prepare-gtfs.ts \
  --public sptrans=/data/sptrans-gtfs \
  --public artesp=/data/artesp-gtfs \
  --out /data/motis/routing
```

To add a reviewed preferred rail directory, pass it with the reviewed mapping:

```sh
bun tools/routing/prepare-gtfs.ts \
  --public sptrans=/data/sptrans-gtfs \
  --public artesp=/data/artesp-gtfs \
  --preferred-rail /data/preferred-rail-gtfs \
  --mapping /data/rail-mapping.reviewed.json \
  --out /data/motis/routing
```

Check replacement coverage in the generated manifest. The [preparation tests](prepare-gtfs.test.ts) cover partial directions, geometry, dates and transfer restrictions.

## Review station candidates and coverage

The candidate helper reads original, unmerged station points and public rail
stop memberships. Run it with a database environment configured for the public
catalogs:

```sh
bun --env-file=apps/metro-backend/.env \
  tools/routing/export-station-candidates.ts \
  --out /data/rail-mapping.candidates.json
```

Candidate output deliberately has `reviewedAt: null`. Resolve every ambiguous
or missing point in `issues` and `unmatched`, confirm each line/station match,
and fill every relevant route's `directions` with the actual direction ID and
the full ordered station-code sequence. Mark a direction complete only after
checking the source trip patterns. Set `reviewedAt` only after this review.
Candidate coordinates identify stations; they do not identify a platform,
entrance, exit, or transfer path.

Review same-named stations separately for each line. Supply platform and pathway details only when verified. Keep the reviewed mapping private.

For named volumes, follow the [worker deployment and rollback checklist](../../docker/motis/HOST-SETUP.md). The local commands above use filesystem paths.
