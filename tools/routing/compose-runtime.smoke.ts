import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { mkdir, readlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { strict as assert } from 'node:assert';
import { activateDeployment, atomicJson, optionalJson, readJson, repositoryRoot, run, type Deployment, type RefreshConfig } from './refresh-runtime';
import { applyNamedDeployment, findComposeService, inspectContainer, reconcileNamedRouter, verifyNamedDeployment } from './compose-runtime';
import { discoverRuntime, initializeVolumes } from './compose-worker';
import { activateRoutingDeployment, recoverDeployment } from './refresh-motis';

// Uses synthetic Node containers in an isolated project; never starts the app,
// downloads provider data, or operates on the deployment's real containers.
async function inside(): Promise<void> {
  const project = process.env['SMOKE_PROJECT'];
  const firstImage = process.env['SMOKE_FIRST_IMAGE'];
  const nextImage = process.env['SMOKE_NEXT_IMAGE'];
  if (!project || !firstImage || !nextImage) throw new Error('Smoke fixture settings are missing');
  const runtime = discoverRuntime(await inspectContainer(hostname()));
  assert.equal(runtime.project, project);
  assert.equal(runtime.dataVolume, `${project}-data`);
  await initializeVolumes();
  const config: RefreshConfig = {
    ...await readJson<RefreshConfig>(join(repositoryRoot, 'docker/motis/refresh.config.example.json')),
    stateDirectory: '/routing/state', releaseDirectory: '/routing/data/releases',
    composeRuntime: runtime,
  };
  const release = async (name: string, image: string): Promise<Deployment> => {
    const root = `/routing/data/releases/${name}`;
    await mkdir(`${root}/input/routing`, { recursive: true });
    await mkdir(`${root}/data`);
    await writeFile(`${root}/input/routing/transfer-rules.json`, JSON.stringify({ release: name }));
    return { image, inputDirectory: `${root}/input`, dataDirectory: `${root}/data`, configPath: '', command: [], entrypoint: [] };
  };
  const disabled: Deployment = { image: firstImage, inputDirectory: '', dataDirectory: '', configPath: '', command: [], entrypoint: [], enabled: false };
  const first = await release('first', firstImage);
  const next = await release('next', nextImage);
  const bad = await release('bad', nextImage);
  const operations = {
    restartBackend: true,
    apply: (deployment: Deployment) => applyNamedDeployment(config, deployment, true),
    verify: (deployment: Deployment) => verifyNamedDeployment(config, deployment, true),
  };
  await mkdir(config.stateDirectory, { recursive: true });
  await activateRoutingDeployment(config, disabled, first);
  const initial = await findComposeService(runtime, 'motis');
  const backend = await findComposeService(runtime, 'backend');
  assert.equal(backend?.State.Health?.Status, 'healthy');
  assert(backend);
  const backendStarted = () => run('docker', ['inspect', '--format', '{{.State.StartedAt}}', backend.Id], { capture: true });
  const initialStart = await backendStarted();
  await activateRoutingDeployment(config, first, next);
  const replaced = await findComposeService(runtime, 'motis');
  assert(initial && replaced && backend);
  assert.notEqual(initial?.Id, replaced?.Id, 'Changing image must recreate only the router');
  assert.equal((await findComposeService(runtime, 'backend'))?.Id, backend.Id);
  assert.equal(await backendStarted(), initialStart, 'Graph activation must leave the backend running');
  assert.equal(await readlink('/routing/data/active'), 'releases/next');
  assert.deepEqual(await readJson('/routing/rules/transfer-rules.json'), { release: 'next' });
  await assert.rejects(activateDeployment(config.stateDirectory, next, bad, { ...operations, verify: async (deployment) => {
    if (deployment === bad) {
      assert.equal(await backendStarted(), initialStart);
      throw new Error('Synthetic readiness failure');
    }
    await operations.verify(deployment);
  } }));
  assert.equal(await readlink('/routing/data/active'), 'releases/next');
  assert.deepEqual(await optionalJson('/routing/state/active.json'), next);
  assert.equal(await optionalJson('/routing/state/pending.json'), undefined);
  assert.equal((await findComposeService(runtime, 'backend'))?.State.Health?.Status, 'healthy');
  assert.equal(await backendStarted(), initialStart);
  // Simulate a crash between removing and recreating a router image. Recovery
  // must reuse its saved template and restore the old image/rules pair.
  await atomicJson('/routing/state/pending.json', {
    previous: first, next, rollbackTarget: disabled, restartBackend: true,
  });
  await run('docker', ['stop', backend.Id], { capture: true });
  await run('docker', ['rm', '-f', replaced.Id], { capture: true });
  await recoverDeployment(config);
  assert.equal(await readlink('/routing/data/active'), 'releases/first');
  assert.deepEqual(await readJson('/routing/rules/transfer-rules.json'), { release: 'first' });
  assert.equal((await findComposeService(runtime, 'motis'))?.Config.Image, firstImage);
  assert.equal((await findComposeService(runtime, 'backend'))?.State.Health?.Status, 'healthy');
  // Simulate Compose replacing a held router with the current pin.
  const held = { ...first, rollbackHoldFingerprint: 'new' };
  await atomicJson('/routing/state/active.json', held);
  await applyNamedDeployment(config, { ...first, image: nextImage }, false);
  assert.equal((await findComposeService(runtime, 'motis'))?.Config.Image, nextImage);
  const before = await backendStarted();
  await reconcileNamedRouter(config);
  const restored = await findComposeService(runtime, 'motis');
  assert.equal(restored?.Config.Image, firstImage);
  assert.equal(restored?.State.Health?.Status, 'healthy');
  assert.deepEqual(await optionalJson('/routing/state/active.json'), held);
  assert.equal(await backendStarted(), before);
  await reconcileNamedRouter(config);
  assert.equal((await findComposeService(runtime, 'motis'))?.Id, restored?.Id);
  console.log('Named-volume activation, image replacement, rollback and interrupted recovery passed.');
}

async function main(): Promise<void> {
  if (process.argv[2] === '--inside') { await inside(); return; }
  const image = process.env['MOTIS_WORKER_IMAGE'];
  if (!image) throw new Error('Set MOTIS_WORKER_IMAGE to the locally built worker image');
  const project = `metro-routing-smoke-${randomUUID().slice(0, 8)}`;
  const volumes = ['data', 'state', 'rules'].map((name) => `${project}-${name}`);
  const firstImage = `${project}:first`;
  const nextImage = `${project}:next`;
  const donor = `${project}-donor`;
  const containers = [donor, `${project}-motis`, `${project}-backend`, `${project}-worker`];
  const server = 'require("node:http").createServer((_, response) => response.end("ok")).listen(8080, "0.0.0.0"); process.on("SIGTERM", () => process.exit(0))';
  try {
    await run('docker', ['network', 'create', project], { capture: true });
    for (const volume of volumes) await run('docker', ['volume', 'create', volume], { capture: true });
    await run('docker', ['create', '--name', donor, '--entrypoint', 'node', image, '-e', server], { capture: true });
    await run('docker', ['commit', '--change', 'LABEL org.yudi.metro.routing-rules=atomic-v1', donor, firstImage], { capture: true });
    await run('docker', ['commit', '--change', 'LABEL org.yudi.metro.routing-rules=atomic-v1',
      '--change', 'LABEL metro.smoke.next=true', donor, nextImage], { capture: true });
    for (const service of ['motis', 'backend']) {
      await run('docker', ['run', '-d', '--name', `${project}-${service}`, '--network', project, '--network-alias', service,
        '--label', `com.docker.compose.project=${project}`, '--label', `com.docker.compose.service=${service}`,
        '--label', 'com.docker.compose.oneoff=False',
        '--mount', `type=volume,src=${project}-${service === 'motis' ? 'data' : 'rules'},dst=${service === 'motis' ? '/routing/data' : '/app/routing-rules'},readonly`,
        '--health-cmd', 'node -e "fetch(\'http://127.0.0.1:8080\').then(() => process.exit(0)).catch(() => process.exit(1))"',
        '--health-interval', '1s', '--health-timeout', '5s', '--health-retries', '5',
        '--entrypoint', 'node', firstImage, '-e', server], { capture: true });
    }
    await run('docker', ['run', '--rm', '--name', `${project}-worker`, '--network', project,
      '--label', `com.docker.compose.project=${project}`, '--label', 'com.docker.compose.service=routing-worker',
      '--mount', 'type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock',
      ...volumes.flatMap((volume, index) => ['--mount', `type=volume,src=${volume},dst=/routing/${['data', 'state', 'rules'][index]}`]),
      '-e', `SMOKE_PROJECT=${project}`, '-e', `SMOKE_FIRST_IMAGE=${firstImage}`, '-e', `SMOKE_NEXT_IMAGE=${nextImage}`,
      '--entrypoint', 'bun', image, 'tools/routing/compose-runtime.smoke.ts', '--inside'], { timeoutMs: 180_000 });
  } finally {
    await run('docker', ['rm', '-f', ...containers], { capture: true, quiet: true }).catch(() => undefined);
    await run('docker', ['image', 'rm', firstImage, nextImage], { capture: true, quiet: true }).catch(() => undefined);
    for (const volume of volumes) await run('docker', ['volume', 'rm', volume], { capture: true, quiet: true }).catch(() => undefined);
    await run('docker', ['network', 'rm', project], { capture: true, quiet: true }).catch(() => undefined);
  }
}

void main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
