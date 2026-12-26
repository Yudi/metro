# Legacy station image reassignment

Run this preparation step before deploying line-qualified station image identities.
Existing image objects and copyright records stay unchanged; the tool updates
only assignment identities, ordering, line scopes, and default flags.
It requires the current application schema, including `station_images.isDefault`.
The tool does not apply missing schema migrations.

Inspect the read-only plan against the intended database:

```bash
bun --env-file=apps/metro-backend/.env tools/station-images/reassign-legacy-identities.ts
```

Review every `unresolved` entry and create a JSON object mapping each image's exact
`key` to one of its reported candidate identities:

```json
{
  "station-images/rail/example.avif": "lapalinha7"
}
```

Preview the reviewed assignments before applying them:

```bash
bun --env-file=apps/metro-backend/.env tools/station-images/reassign-legacy-identities.ts --assignments /absolute/path/to/reviewed-assignments.json
```

Obtain database owner approval before adding `--apply`. Schedule the table locks for a maintenance window. Resolve every ambiguous or missing catalog entry first.

Retain the reviewed plan for rollback: it includes each image's previous identity,
position, line scopes, and default flag.
Refresh the image manifest in any already-open browser sessions after applying.
