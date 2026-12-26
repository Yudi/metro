import {
  parseRoutingManifest,
  renderMotisConfig,
} from './config-generation';

describe('MOTIS config generation', () => {
  it('uses each validated manifest MOTIS tag while keeping the prepared feed directory', () => {
    const feeds = parseRoutingManifest({
      version: 1,
      feeds: [
        {
          feedId: 'sptrans',
          motisTag: 'bus-schedule',
          directory: 'feeds/sptrans',
        },
        {
          feedId: 'artesp',
          motisTag: 'coach-schedule',
          directory: 'feeds/artesp',
        },
        {
          feedId: 'preferred',
          motisTag: 'preferred',
          directory: 'feeds/preferred',
        },
      ],
    });

    const config = renderMotisConfig(
      feeds.map((feed) => ({
        tag: feed.motisTag,
        path: `/input/routing/${feed.directory}`,
      })),
    );

    expect(config).toContain('  n_threads: 4');
    expect(config).toContain('    bus-schedule:\n      path: "/input/routing/feeds/sptrans"');
    expect(config).toContain('    coach-schedule:\n      path: "/input/routing/feeds/artesp"');
    expect(config).toContain('    preferred:\n      path: "/input/routing/feeds/preferred"');
    expect(config).not.toContain('    sptrans:');
    expect(config).not.toContain('    artesp:');
  });

  it('quotes native input paths and binds a native preview to loopback', () => {
    const config = renderMotisConfig(
      [{ tag: 'sptrans', path: '/tmp/routing inputs/feeds/sptrans' }],
      { osmPath: '/tmp/routing inputs/map.osm.pbf', host: '127.0.0.1' },
    );
    expect(config).toContain('  host: 127.0.0.1');
    expect(config).toContain('osm: "/tmp/routing inputs/map.osm.pbf"');
    expect(config).toContain('path: "/tmp/routing inputs/feeds/sptrans"');
  });

  it('rejects duplicate MOTIS tags before rendering colliding source identities', () => {
    expect(() =>
      parseRoutingManifest({
        version: 1,
        feeds: [
          { feedId: 'sptrans', motisTag: 'same', directory: 'feeds/sptrans' },
          { feedId: 'artesp', motisTag: 'same', directory: 'feeds/artesp' },
        ],
      }),
    ).toThrow('MOTIS dataset tags must be unique');
  });
});
