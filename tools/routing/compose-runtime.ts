import { request } from 'node:http';
import { access, copyFile, mkdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { activateWithRules, atomicJson, optionalJson, refreshOwner, run, type ComposeRuntime, type Deployment, type RefreshConfig } from './refresh-runtime';

export interface DockerContainer {
  Id: string;
  Name: string;
  Image: string;
  Config: { Image: string; Labels: Record<string, string>; Env: string[]; [key: string]: unknown };
  HostConfig: Record<string, unknown>;
  Mounts: Array<{ Type: string; Name?: string; Destination: string }>;
  NetworkSettings: { Networks: Record<string, { Aliases?: string[]; IPAMConfig?: unknown }> };
  State: { Running: boolean; Status?: string; Health?: { Status: string } };
}

export async function inspectContainer(id: string): Promise<DockerContainer> {
  return JSON.parse(await run('docker', ['inspect', id], { capture: true }))[0] as DockerContainer;
}

export async function findComposeService(runtime: ComposeRuntime, service: string): Promise<DockerContainer | undefined> {
  const ids = (await run('docker', ['ps', '-aq', '--filter', `label=com.docker.compose.project=${runtime.project}`,
    '--filter', `label=com.docker.compose.service=${service}`, '--filter', 'label=com.docker.compose.oneoff=False'], { capture: true })).split(/\s+/).filter(Boolean);
  if (ids.length > 1) throw new Error(`Expected one Compose ${service} container`);
  return ids[0] ? inspectContainer(ids[0]) : undefined;
}

/** Reuse the deployed container settings, including its Compose identity. */
export function routerCreateSpec(container: DockerContainer, image: string): Record<string, unknown> {
  return {
    ...container.Config, Image: image,
    HostConfig: container.HostConfig,
    NetworkingConfig: { EndpointsConfig: Object.fromEntries(Object.entries(container.NetworkSettings.Networks).map(([network, endpoint]) => [network, {
      Aliases: endpoint.Aliases?.filter((alias) => alias !== container.Id && alias !== container.Id.slice(0, 12)),
      ...(endpoint.IPAMConfig ? { IPAMConfig: endpoint.IPAMConfig } : {}),
    }])) },
  };
}

async function createRouter(container: DockerContainer, image: string): Promise<string> {
  const body = JSON.stringify(routerCreateSpec(container, image));
  return new Promise((resolveCreate, reject) => {
    const connection = request({ socketPath: '/var/run/docker.sock', path: `/containers/create?name=${encodeURIComponent(container.Name.replace(/^\//, ''))}`,
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }, timeout: 30_000 }, (response) => {
      let output = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => { output += chunk; });
      response.on('error', reject);
      response.on('end', () => {
        if (response.statusCode !== 201) { reject(new Error('Docker could not recreate the routing container')); return; }
        try { resolveCreate((JSON.parse(output) as { Id: string }).Id); } catch (error) { reject(error); }
      });
    });
    connection.on('timeout', () => connection.destroy(new Error('Docker create timed out')));
    connection.on('error', reject);
    connection.end(body);
  });
}

export function namedDataMount(runtime: ComposeRuntime): string[] {
  return ['--mount', `type=volume,src=${runtime.dataVolume},dst=/routing/data`];
}

export async function publishNamedRelease(
  config: RefreshConfig,
  deployment: Deployment,
  startRouter?: () => Promise<void>,
): Promise<void> {
  const runtime = config.composeRuntime;
  if (!runtime || !config.releaseDirectory) throw new Error('Named-volume runtime is not configured');
  const root = dirname(config.releaseDirectory);
  await mkdir(runtime.rulesDirectory, { recursive: true });
  const temporary = join(root, 'active.next');
  await rm(temporary, { force: true });
  if (deployment.enabled === false) {
    await rm(join(root, 'active'), { force: true });
    await rm(join(runtime.rulesDirectory, 'transfer-rules.json'), { force: true });
    return;
  }
  const release = dirname(deployment.dataDirectory);
  const destination = relative(root, release);
  if (!destination.startsWith('releases/') || destination.includes('..')) throw new Error('Routing release is outside the data volume');
  await activateWithRules(runtime.rulesDirectory, deployment, async () => {
    await symlink(destination, temporary);
    await rename(temporary, join(root, 'active'));
    await startRouter?.();
  });
}

export async function requireComposeBackend(config: RefreshConfig): Promise<void> {
  const runtime = config.composeRuntime;
  if (!runtime) return;
  const backend = await findComposeService(runtime, 'backend');
  if (!backend) return; // It may still be waiting for the existing migration jobs.
  const label = await run('docker', ['image', 'inspect', backend.Image, '--format', '{{index .Config.Labels "org.yudi.metro.routing-rules"}}'], { capture: true });
  if (label !== 'atomic-v1' || !backend.Mounts.some((mount) => mount.Type === 'volume' && mount.Destination === '/app/routing-rules')) {
    throw new Error('Deploy the updated backend and routing named volumes before activation');
  }
}

// Compose can recreate MOTIS from its current pin while the volume still
// contains a rolled-back graph. Refresh scheduling intentionally honors that hold.
export async function mismatchedRouterDeployment(
  config: RefreshConfig, find = findComposeService,
): Promise<Deployment | undefined> {
  if (!config.composeRuntime) return;
  const active = await optionalJson<Deployment>(join(config.stateDirectory, 'active.json'));
  if (!active || active.enabled === false) return;
  const router = await find(config.composeRuntime, 'motis');
  // A crash after container creation but before docker start leaves the
  // correct image in the created state. Respect deliberately stopped routers.
  if (router?.Config.Image !== active.image || router?.State.Status === 'created') return active;
  // Reconciliation itself can be interrupted after starting the right image.
  if (router.State.Running) {
    try { await access(join(config.composeRuntime.rulesDirectory, 'transfer-rules.json')); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return active;
      throw error;
    }
  }
}

/** Recheck under refresh.lock before changing a router observed by the watcher. */
export async function reconcileNamedRouter(config: RefreshConfig): Promise<void> {
  const active = await mismatchedRouterDeployment(config);
  if (active) {
    // The active rules have not changed, so the backend can stay online.
    await applyNamedDeployment(config, active, false);
  }
}

async function routerImageId(image: string): Promise<string> {
  const inspect = () => run('docker', ['image', 'inspect', image, '--format', '{{.Id}}'], { capture: true });
  try {
    return await inspect();
  } catch {
    // An older pin may have been pruned since the previous activation.
    await run('docker', ['pull', image]);
    return inspect();
  }
}

export async function applyNamedDeployment(config: RefreshConfig, deployment: Deployment, restartBackend: boolean): Promise<void> {
  const runtime = config.composeRuntime;
  if (!runtime) throw new Error('Named-volume runtime is not configured');
  await requireComposeBackend(config);
  const backend = restartBackend ? await findComposeService(runtime, 'backend') : undefined;
  if (restartBackend && !backend) throw new Error('The Compose backend disappeared during routing activation');
  const desired = deployment.enabled === false ? undefined : await routerImageId(deployment.image);
  const router = await findComposeService(runtime, 'motis');
  const templatePath = join(config.stateDirectory, 'router-template.json');
  if (router) {
    if (!router.Mounts.some((mount) => mount.Name === runtime.dataVolume && mount.Destination === '/routing/data')) {
      throw new Error('Deploy the Compose MOTIS named-volume configuration before activation');
    }
    await atomicJson(templatePath, router);
    if (router.State.Running) {
      await run('docker', ['stop', '--time', '30', router.Id], { capture: true });
    }
  }
  const template = router ?? await optionalJson<DockerContainer>(templatePath);
  if (!template) throw new Error('The Compose MOTIS service has not been created yet');
  await publishNamedRelease(config, deployment, async () => {
    if (!desired) throw new Error('Missing MOTIS image');
    const current = await findComposeService(runtime, 'motis');
    let id = current?.Id;
    if (!current || current.Image !== desired || current.Config.Image !== deployment.image) {
      if (current) await run('docker', ['rm', current.Id], { capture: true });
      id = await createRouter(template, deployment.image);
    }
    await run('docker', ['start', id ?? template.Id], { capture: true });
    await waitForComposeService(runtime, 'motis');
  });
  // Only a pending journal from the previous worker can require this.
  if (backend && !backend.State.Running) {
    await run('docker', ['start', backend.Id], { capture: true });
  }
}

export async function waitForComposeService(runtime: ComposeRuntime, service: string): Promise<void> {
  const deadline = Date.now() + 600_000;
  while (Date.now() < deadline) {
    const container = await findComposeService(runtime, service);
    if (container?.State.Running && container.State.Health?.Status === 'healthy') return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 2_000));
  }
  throw new Error(`Compose service is not ready: ${service}`);
}

export async function verifyNamedDeployment(config: RefreshConfig, deployment: Deployment, restartBackend: boolean): Promise<void> {
  const runtime = config.composeRuntime;
  if (!runtime) throw new Error('Named-volume runtime is not configured');
  if (deployment.enabled !== false) await waitForComposeService(runtime, 'motis');
  if (restartBackend) await waitForComposeService(runtime, 'backend');
}

export async function exportComposePreferred(config: RefreshConfig, output: string): Promise<void> {
  const runtime = config.composeRuntime;
  if (!runtime || !config.mappingFile) throw new Error('Preferred rail mapping is missing');
  const service = await findComposeService(runtime, 'metro-core-private');
  if (!service) throw new Error('The private Compose service is not ready for schedule export');
  if (config.preferredImage && service.Image !== config.preferredImage) {
    throw new Error('The private routing image changed; reload its reviewed mapping before exporting');
  }
  const environment = join(config.stateDirectory, 'preferred.env');
  if (service.Config.Env.some((entry) => /[\r\n]/.test(entry))) throw new Error('The private exporter environment contains unsupported multiline values');
  await writeFile(environment, `${service.Config.Env.join('\n')}\n`, { mode: 0o600 });
  // Use the running private image and its environment; no private code or
  // source-specific credential names are needed in the public worker.
  const mapping = join(dirname(config.releaseDirectory ?? ''), 'preferred-mapping.json');
  const holidays = join(dirname(config.releaseDirectory ?? ''), 'preferred-holidays.txt');
  try {
    await copyFile(config.mappingFile, mapping);
    if (process.env['MOTIS_HOLIDAYS_FILE']) await copyFile(process.env['MOTIS_HOLIDAYS_FILE'], holidays);
    await run('docker', ['run', '--rm', '--user', '0:0', '--network', runtime.network,
      '--label', `metro.motis.refresh=${refreshOwner(config)}`,
      '--env-file', environment, ...namedDataMount(runtime), '--entrypoint', 'node', service.Image,
      '/app/tools/routing/refresh-preferred.mjs', '--mapping', mapping, '--out', output,
      ...(process.env['MOTIS_HOLIDAYS_FILE'] ? ['--holidays-file', holidays] : []),
    ]);
  } finally { await rm(environment, { force: true }); }
}
