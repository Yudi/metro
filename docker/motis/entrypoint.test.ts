import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const entrypoint = resolve(import.meta.dir, 'entrypoint.sh');
const workspaces: string[] = [];

function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'metro-motis-entrypoint-'));
  workspaces.push(root);
  const data = join(root, 'data');
  mkdirSync(data);
  const binary = join(root, 'motis');
  const revision = join(root, 'timing-version');
  const calls = join(root, 'calls');
  writeFileSync(revision, 'duration-test-revision\n');
  writeFileSync(binary, [
    '#!/bin/sh',
    'set -eu',
    'echo "${MIMALLOC_PURGE_DELAY-unset} ${MIMALLOC_ALLOW_THP-unset}"',
    'printf "%s\\n" "$*" >> "$MOTIS_TEST_CALLS"',
    'if [ "${1:-}" = import ]; then',
    '  touch "$MOTIS_TEST_DATA/tt.bin"',
    '  if [ "${MOTIS_TEST_FAIL:-0}" = 1 ]; then exit 1; fi',
    'fi',
    '',
  ].join('\n'), { mode: 0o755 });
  const invoke = (importing: boolean, fail = false, positional = false, extraEnvironment: NodeJS.ProcessEnv = {}) => spawnSync('sh', [
    entrypoint, ...(importing ? ['import', '--data', data]
      : positional ? ['server', data] : ['server', '--data', data]),
  ], {
    env: {
      ...process.env,
      MIMALLOC_PURGE_DELAY: undefined,
      MIMALLOC_ALLOW_THP: undefined,
      MOTIS_BINARY: binary,
      MOTIS_TIMING_VERSION_FILE: revision,
      MOTIS_TEST_CALLS: calls,
      MOTIS_TEST_DATA: data,
      MOTIS_TEST_FAIL: fail ? '1' : '0',
      ...extraEnvironment,
    },
    encoding: 'utf8',
  });
  return { data, calls, revision, invoke };
}

afterEach(() => {
  for (const root of workspaces.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('physical-duration routing data activation', () => {
  it('tunes only the server allocator and respects explicit settings including zero', () => {
    const { invoke } = workspace();
    const imported = invoke(true);
    expect(imported.status).toBe(0);
    expect(imported.stdout.trim()).toBe('unset unset');
    expect(invoke(false).stdout.trim()).toBe('200 0');
    const overridden = invoke(false, false, true, {
      MIMALLOC_PURGE_DELAY: '0',
      MIMALLOC_ALLOW_THP: '1',
    });
    expect(overridden.status).toBe(0);
    expect(overridden.stdout.trim()).toBe('0 1');
  });

  it('rejects unprepared official-image inputs before writing a pending import', () => {
    const { data, invoke } = workspace();
    const inputVersion = join(data, '..', 'input-version');
    writeFileSync(inputVersion, 'old-inputs\n');
    expect(invoke(true, false, false, { MOTIS_INPUT_VERSION_FILE: inputVersion }).status).toBe(1);
    expect(existsSync(join(data, '.physical-duration-import'))).toBe(false);
    writeFileSync(inputVersion, 'official-inputs-v1\n');
    expect(invoke(true, false, false, { MOTIS_INPUT_VERSION_FILE: inputVersion }).status).toBe(0);
  });

  it('blocks serving an unverified legacy graph without modifying it', () => {
    const { data, calls, invoke } = workspace();
    writeFileSync(join(data, 'tt.bin'), 'legacy-data');
    expect(invoke(false).status).toBe(1);
    expect(readFileSync(join(data, 'tt.bin'), 'utf8')).toBe('legacy-data');
    expect(existsSync(calls)).toBe(false);
  });

  it('requires a separate directory instead of importing over unverified caches', () => {
    const { data, calls, invoke } = workspace();
    writeFileSync(join(data, 'tt.bin'), 'legacy-data');
    expect(invoke(true).status).toBe(1);
    expect(readFileSync(join(data, 'tt.bin'), 'utf8')).toBe('legacy-data');
    expect(existsSync(calls)).toBe(false);
  });

  it('activates a fresh graph only after a successful import', () => {
    const { data, calls, invoke } = workspace();
    expect(invoke(true).status).toBe(0);
    expect(readFileSync(join(data, '.physical-duration-version'), 'utf8')).toBe('duration-test-revision\n');
    expect(existsSync(join(data, '.physical-duration-import'))).toBe(false);
    expect(invoke(false).status).toBe(0);
    expect(readFileSync(calls, 'utf8')).toContain(`server --data ${data}\n`);
  });

  it('normalizes a positional server path so the native CLI opens the checked graph', () => {
    const { data, calls, invoke } = workspace();
    expect(invoke(true).status).toBe(0);
    expect(invoke(false, false, true).status).toBe(0);
    expect(readFileSync(calls, 'utf8')).toContain(`server --data ${data}\n`);
  });

  it('keeps a failed import unavailable while allowing a matching retry', () => {
    const { data, invoke } = workspace();
    expect(invoke(true, true).status).toBe(1);
    expect(existsSync(join(data, '.physical-duration-version'))).toBe(false);
    expect(invoke(false).status).toBe(1);
    expect(invoke(true).status).toBe(0);
    expect(invoke(false).status).toBe(0);
  });

  it('does not serve an old completed graph during a failed refresh', () => {
    const { invoke } = workspace();
    expect(invoke(true).status).toBe(0);
    expect(invoke(true, true).status).toBe(1);
    expect(invoke(false).status).toBe(1);
  });

  it('rejects routing data imported by another timing revision', () => {
    const { data, calls, invoke } = workspace();
    writeFileSync(join(data, '.physical-duration-version'), 'old-revision\n');
    expect(invoke(false).status).toBe(1);
    expect(invoke(true).status).toBe(1);
    expect(existsSync(calls)).toBe(false);
  });

  it('rejects a completed graph after its source compatibility fingerprint changes', () => {
    const { data, calls, revision, invoke } = workspace();
    expect(invoke(true).status).toBe(0);
    const importedData = readFileSync(join(data, 'tt.bin'), 'utf8');
    writeFileSync(revision, 'new-source-lock-and-patch-fingerprint\n');

    expect(invoke(false).status).toBe(1);
    expect(readFileSync(join(data, 'tt.bin'), 'utf8')).toBe(importedData);
    expect(readFileSync(calls, 'utf8').trim().split('\n')).toHaveLength(1);
  });
});
