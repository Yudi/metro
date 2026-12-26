export interface FeedManifestEntry {
  feedId: string;
  motisTag: string;
  directory: string;
}

export interface MotisDatasetConfig {
  tag: string;
  path: string;
}

export function parseRoutingManifest(value: unknown): FeedManifestEntry[] {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    !('version' in value) ||
    value.version !== 1 ||
    !('feeds' in value) ||
    !Array.isArray(value.feeds)
  ) {
    throw new Error('routing manifest has an unsupported shape');
  }

  const entries = value.feeds.map((entry: unknown): FeedManifestEntry => {
    if (
      typeof entry !== 'object' ||
      entry === null ||
      Array.isArray(entry) ||
      !('feedId' in entry) ||
      typeof entry.feedId !== 'string' ||
      !('motisTag' in entry) ||
      typeof entry.motisTag !== 'string' ||
      !('directory' in entry) ||
      typeof entry.directory !== 'string'
    ) {
      throw new Error('routing manifest contains an invalid feed entry');
    }
    if (
      !/^[a-z0-9][a-z0-9-]{0,31}$/.test(entry.feedId) ||
      !/^[A-Za-z0-9-]{1,64}$/.test(entry.motisTag) ||
      entry.directory !== `feeds/${entry.feedId}` ||
      (entry.feedId === 'preferred' && entry.motisTag !== 'preferred')
    ) {
      throw new Error('routing manifest contains an unsupported feed path or tag');
    }
    return {
      feedId: entry.feedId,
      motisTag: entry.motisTag,
      directory: entry.directory,
    };
  });

  if (new Set(entries.map((entry) => entry.feedId)).size !== entries.length) {
    throw new Error('prepared feed IDs must be unique');
  }
  if (new Set(entries.map((entry) => entry.motisTag)).size !== entries.length) {
    throw new Error('MOTIS dataset tags must be unique');
  }
  return entries;
}

export function renderMotisConfig(
  datasets: readonly MotisDatasetConfig[],
  options: { osmPath?: string; host?: string } = {},
): string {
  return [
    'server:',
    `  host: ${options.host ?? '0.0.0.0'}`,
    '  port: 8080',
    // Bound per-thread routing state even on hosts with many logical CPUs.
    '  n_threads: 4',
    '  when_unhealthy_return_error: true',
    '',
    `osm: ${JSON.stringify(options.osmPath ?? '/input/sao-paulo.osm.pbf')}`,
    'street_routing: true',
    'geocoding: false',
    'osr_footpath: true',
    '',
    'timetable:',
    '  first_day: TODAY',
    '  num_days: 365',
    '  with_shapes: true',
    '  adjust_footpaths: true',
    '  update_interval: 60',
    '  max_matching_distance: 25.0',
    '  default_transfer_time: 2',
    '  merge_dupes_intra_src: false',
    '  merge_dupes_inter_src: false',
    '  link_stop_distance: 0',
    '  datasets:',
    ...datasets.flatMap(({ tag, path }) => [`    ${tag}:`, `      path: ${JSON.stringify(path)}`]),
    '',
    '# No live feed is configured by default. Add a dataset-local GTFS-RT feed',
    '# only after confirming its trip and stop IDs against this static dataset.',
    '',
  ].join('\n');
}
