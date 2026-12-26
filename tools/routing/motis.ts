import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compose, loadRefreshConfig, optionalJson, repositoryRoot, run, type Deployment } from './refresh-runtime';
import { activateRoutingDeployment, recoverDeployment, refreshMotis, snapshotDeployment } from './refresh-motis';
import { demandPaths, prepareDemandDirectories, publishDemandStatus, refreshOnDemand } from './refresh-demand';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const locked = args[0] === '--locked';
  if (locked) args.shift();
  let configPath = resolve(repositoryRoot, 'docker/motis/refresh.config.json');
  if (args[0] === '--config') {
    args.shift();
    const path = args.shift();
    if (!path) throw new Error('--config requires a file path');
    configPath = resolve(path);
  }
  const command = args.shift();
  if (!command || command === '--help') {
    console.log('Usage: bun tools/routing/motis.ts [--config FILE] refresh|demand-refresh|prepare-demand|rollback|status|compose [compose arguments]\nRun in the routing worker or source checkout. All operations share the refresh lock.');
    return;
  }
  if (!['refresh', 'demand-refresh', 'prepare-demand', 'rollback', 'status', 'compose'].includes(command)) throw new Error('Unknown routing command');
  const config = await loadRefreshConfig(configPath);
  await mkdir(config.stateDirectory, { recursive: true });
  if (!locked) {
    // A path-triggered request must survive an overlapping manual operation.
    const lock = command === 'demand-refresh' ? ['--timeout', '21600'] : ['--nonblock'];
    await run('flock', [...lock, resolve(config.stateDirectory, 'refresh.lock'), process.execPath,
      resolve(repositoryRoot, 'tools/routing/motis.ts'), '--locked', '--config', configPath, command, ...args], { timeoutMs: 13 * 60 * 60_000 });
    return;
  }
  if (command === 'status') {
    for (const file of ['active.json', 'last-success.json', 'last-failure.json', 'demand-attempt.json']) {
      const value = await optionalJson(resolve(config.stateDirectory, file));
      if (value) console.log(file, JSON.stringify(value, null, 2));
    }
    console.log('demand status', await optionalJson(demandPaths(config).status));
    return;
  }
  if (command === 'refresh' || command === 'demand-refresh') {
    // Bound actual work independently of time spent waiting for the lock.
    const deadline = setTimeout(() => process.kill(process.pid, 'SIGTERM'), 6 * 3_600_000);
    deadline.unref();
    try {
      await refreshOnDemand(config, () => refreshMotis(config), {
        force: command === 'refresh', recover: () => recoverDeployment(config),
      });
    } finally { clearTimeout(deadline); }
    return;
  }
  await prepareDemandDirectories(config);
  await recoverDeployment(config);
  if (command === 'prepare-demand') { await publishDemandStatus(config); return; }
  const active = await optionalJson<Deployment>(resolve(config.stateDirectory, 'active.json'));
  if (command === 'compose') {
    if (config.composeRuntime) throw new Error('Use your normal docker compose commands for this named-volume deployment');
    // Never bypass the recorded image/data pairing when deploying application updates.
    console.log(await compose(config, active, args));
    return;
  }
  const previous = await optionalJson<Deployment>(resolve(config.stateDirectory, 'previous.json'));
  if (!previous) throw new Error('No previous routing deployment has been recorded');
  await activateRoutingDeployment(config, active ?? await snapshotDeployment(config), {
    ...previous,
    rollbackHoldFingerprint: config.expectedImportFingerprint,
  });
  // Ensure an unreadable state file cannot be reported as a successful rollback.
  await readFile(resolve(config.stateDirectory, 'active.json'));
  await publishDemandStatus(config);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'Routing operation failed');
    process.exitCode = 1;
  });
}
