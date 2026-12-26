import { validatePublicEnvironment } from './public-environment.validation';

describe('validatePublicEnvironment', () => {
  it('keeps routing disabled without an explicit opt-in', () => {
    expect(validatePublicEnvironment({ DATABASE_URL: 'postgresql://db/metro' }).ROUTING_ENABLED).toBe(false);
  });

  it('ignores MOTIS settings when routing is disabled', () => {
    expect(validatePublicEnvironment({
      DATABASE_URL: 'postgresql://db/metro',
      ROUTING_ENABLED: 'false',
      MOTIS_URL: 'invalid',
      MOTIS_REFRESH_REQUEST_DIR: 'relative',
    }).ROUTING_ENABLED).toBe(false);
  });

  it('rejects an invalid routing toggle', () => {
    expect(() => validatePublicEnvironment({
      DATABASE_URL: 'postgresql://db/metro',
      ROUTING_ENABLED: 'off',
    })).toThrow('ROUTING_ENABLED must be true or false');
  });

  it('requires both optional on-demand refresh mounts and validates local paths', () => {
    const base = { ROUTING_ENABLED: 'true', DATABASE_URL: 'postgresql://db/metro', MOTIS_REFRESH_STATUS_DIR: '/app/refresh/status' };
    expect(() => validatePublicEnvironment(base)).toThrow('Configure MOTIS_REFRESH_STATUS_DIR');
    expect(() => validatePublicEnvironment({ ...base, MOTIS_REFRESH_REQUEST_DIR: 'relative/requests' })).toThrow('absolute local paths');
    expect(validatePublicEnvironment({ ...base, MOTIS_REFRESH_REQUEST_DIR: '/app/refresh/requests' }))
      .toMatchObject({ MOTIS_REFRESH_STATUS_DIR: '/app/refresh/status', MOTIS_REFRESH_REQUEST_DIR: '/app/refresh/requests' });
  });
  it('requires complete optional Web Push configuration', () => {
    const base = { DATABASE_URL: 'postgresql://db/metro' };
    expect(() =>
      validatePublicEnvironment({ ...base, VAPID_PUBLIC_KEY: 'a'.repeat(87) }),
    ).toThrow('Configure VAPID');
    expect(
      validatePublicEnvironment({
        ...base,
        VAPID_PUBLIC_KEY: 'a'.repeat(87),
        VAPID_PRIVATE_KEY: 'b'.repeat(43),
        VAPID_SUBJECT: 'mailto:operations@example.com',
      }).VAPID_SUBJECT,
    ).toBe('mailto:operations@example.com');
  });
  it('accepts required configuration and typed optional dependencies', () => {
    expect(
      validatePublicEnvironment({
        NODE_ENV: 'production',
        ROUTING_ENABLED: 'true',
        DATABASE_URL: 'postgresql://user:pass@db:5432/metro',
        REDIS_URL: 'rediss://redis:6379',
        TYPESENSE_PROTOCOL: 'https',
        TYPESENSE_PORT: '443',
        RAIL_INTEGRATION_GRPC_URL: 'rail-private:50051',
        S3_ENDPOINT: 'https://s3.yudi.me',
        S3_BUCKET: 'metro',
        S3_ACCESS_KEY_ID: 'access-key',
        S3_SECRET_ACCESS_KEY: 'secret-key',
        ALLOWED_ORIGINS:
          ' https://metro.yudi.com.br,https://metro.yudi.com.br ',
      }),
    ).toMatchObject({
      NODE_ENV: 'production',
      TYPESENSE_PORT: '443',
      S3_REGION: 'us-east-1',
      ALLOWED_ORIGINS: 'https://metro.yudi.com.br',
      MOTIS_URL: 'http://127.0.0.1:8080',
      MOTIS_REQUEST_TIMEOUT_MS: 180_000,
      MOTIS_ESTIMATED_FEED_TAGS: 'sptrans,preferred,artesp',
    });
  });

  it('accepts an MOTIS service origin and preserves validated feed tags', () => {
    expect(
      validatePublicEnvironment({
        ROUTING_ENABLED: 'true',
        DATABASE_URL: 'postgresql://db/metro',
        MOTIS_URL: 'https://motis.internal:8443/',
        MOTIS_ESTIMATED_FEED_TAGS:
          ' Preferred,Rail-Schedule-Tag-With-Mixed-Case ',
        MOTIS_TRANSFER_RULES_PATH: '/app/config/transfers.json',
      }),
    ).toMatchObject({
      MOTIS_URL: 'https://motis.internal:8443',
      MOTIS_ESTIMATED_FEED_TAGS:
        'Preferred,Rail-Schedule-Tag-With-Mixed-Case',
      MOTIS_TRANSFER_RULES_PATH: '/app/config/transfers.json',
    });
  });

  it('defaults MOTIS to the host-local development service', () => {
    expect(validatePublicEnvironment({
      ROUTING_ENABLED: 'true',
      DATABASE_URL: 'postgresql://db/metro',
    }).MOTIS_URL).toBe('http://127.0.0.1:8080');
  });

  it.each(['1000', '180000', '300000'])('accepts a bounded MOTIS timeout of %s ms', (value) => {
    expect(validatePublicEnvironment({
      ROUTING_ENABLED: 'true',
      DATABASE_URL: 'postgresql://db/metro',
      MOTIS_REQUEST_TIMEOUT_MS: value,
    }).MOTIS_REQUEST_TIMEOUT_MS).toBe(Number(value));
  });

  it.each(['', '0', '999', '300001', 'Infinity', 'fast', '1000.5'])('rejects invalid MOTIS timeout %s', (value) => {
    expect(() => validatePublicEnvironment({
      ROUTING_ENABLED: 'true',
      DATABASE_URL: 'postgresql://db/metro',
      MOTIS_REQUEST_TIMEOUT_MS: value,
    })).toThrow('MOTIS_REQUEST_TIMEOUT_MS must be an integer between 1000 and 300000');
  });

  it('validates the optional S3 configuration as a complete group', () => {
    const base = { DATABASE_URL: 'postgresql://db/metro' };
    expect(
      validatePublicEnvironment({
        ...base,
        S3_ENDPOINT: 'https://s3.yudi.me/',
        S3_BUCKET: 'metro',
        S3_ACCESS_KEY_ID: 'access-key',
        S3_SECRET_ACCESS_KEY: 'secret-key',
      }).S3_ENDPOINT,
    ).toBe('https://s3.yudi.me');
    expect(() =>
      validatePublicEnvironment({
        ...base,
        S3_ENDPOINT: 'https://s3.yudi.me',
      }),
    ).toThrow('Configure S3_ENDPOINT');
    expect(
      validatePublicEnvironment({
        ...base,
        NODE_ENV: 'production',
      }).NODE_ENV,
    ).toBe('production');
  });

  it.each([
    [{}, 'DATABASE_URL is required'],
    [
      { DATABASE_URL: 'http://db:5432/metro' },
      'DATABASE_URL must use postgres: or postgresql:',
    ],
    [
      {
        DATABASE_URL: 'postgresql://db/metro',
        RAIL_INTEGRATION_GRPC_URL: 'invalid target',
      },
      'RAIL_INTEGRATION_GRPC_URL must use host:port format',
    ],
    [
      {
        DATABASE_URL: 'postgresql://db/metro',
        ALLOWED_ORIGINS: '*',
      },
      'ALLOWED_ORIGINS cannot contain * when credentials are enabled',
    ],
    [
      {
        DATABASE_URL: 'postgresql://db/metro',
        ALLOWED_ORIGINS: 'https://metro.yudi.com.br/path',
      },
      'ALLOWED_ORIGINS contains an invalid origin',
    ],
    [
      {
        DATABASE_URL: 'postgresql://db/metro',
        S3_ENDPOINT: 'https://s3.yudi.me/prefix',
        S3_BUCKET: 'metro',
        S3_ACCESS_KEY_ID: 'access-key',
        S3_SECRET_ACCESS_KEY: 'secret-key',
      },
      'S3_ENDPOINT must be an HTTP(S) origin',
    ],
    [
      {
        ROUTING_ENABLED: 'true',
        DATABASE_URL: 'postgresql://db/metro',
        MOTIS_URL: 'https://user:pass@motis.internal',
      },
      'MOTIS_URL must be an HTTP(S) origin',
    ],
    [
      {
        ROUTING_ENABLED: 'true',
        DATABASE_URL: 'postgresql://db/metro',
        MOTIS_ESTIMATED_FEED_TAGS: 'bad_tag',
      },
      'MOTIS_ESTIMATED_FEED_TAGS must be a comma-separated list',
    ],
    [
      {
        ROUTING_ENABLED: 'true',
        DATABASE_URL: 'postgresql://db/metro',
        MOTIS_TRANSFER_RULES_PATH: '/app/config/transfer rules.json',
      },
      'MOTIS_TRANSFER_RULES_PATH must be a local file path',
    ],
  ])('rejects invalid startup configuration', (environment, message) => {
    expect(() => validatePublicEnvironment(environment)).toThrow(message);
  });
});
