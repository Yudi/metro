import 'reflect-metadata';
import { transitConfig } from '../cities/transit-city';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { Temporal } from '@js-temporal/polyfill';
import { MotisRoutingClient } from './motis-routing.client';
import { MotisTransferRulesLoader } from './motis-transfer-rules.loader';
import { RoutingService } from './routing.service';
import { JourneyPreference } from './routing.graphql';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { RoutingLocation, RoutingTransitMode } from '@metro/shared/routing-contracts';

interface SmokeTest {
  name: string; origin: RoutingLocation; destination: RoutingLocation;
  modes: RoutingTransitMode[]; requiredRoute?: string;
}

/** Exercise the production normalization, constraints, discovery and ranking against a candidate. */
export async function verifyMotis(url: string, transferRulesPath: string, tests: SmokeTest[]): Promise<void> {
  const config = new ConfigService({
    ROUTING_ENABLED: true,
    MOTIS_URL: url, MOTIS_TRANSFER_RULES_PATH: transferRulesPath,
    MOTIS_ESTIMATED_FEED_TAGS: transitConfig.estimatedFeedTags.join(','), MOTIS_REQUEST_TIMEOUT_MS: 180_000,
  });
  const service = new RoutingService(new MotisRoutingClient(new HttpService(), config), config, new MotisTransferRulesLoader(config));
  const now = Temporal.Now.zonedDateTimeISO(transitConfig.city.timeZone);
  let departure = now.add({ minutes: 15 });
  if (departure.hour < 7 || departure.hour >= 22) {
    departure = now.with({ hour: 12, minute: 0, second: 0, millisecond: 0 });
    if (Temporal.ZonedDateTime.compare(departure, now) <= 0) departure = departure.add({ days: 1 });
  }
  const departureTime = departure.toInstant().toString();
  for (const test of tests) {
    const plan = await service.plan({ ...test, departureTime, preference: JourneyPreference.EARLIEST_ARRIVAL });
    if (plan.status !== 'OK' || !plan.itineraries.some((itinerary) => itinerary.legs.some((leg) =>
      leg.mode !== 'WALK' && (!test.requiredRoute || leg.routeShortName === test.requiredRoute),
    ))) throw new Error(`Candidate routing verification failed: ${test.name}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]).endsWith('/verify-motis.cli.ts')) {
  const { values } = parseArgs({ options: { url: { type: 'string' }, rules: { type: 'string' }, tests: { type: 'string' } } });
  void (async () => {
    if (!values.url || !values.rules || !values.tests) throw new Error('--url, --rules and --tests are required');
    const tests = JSON.parse(await readFile(values.tests, 'utf8')) as SmokeTest[];
    await verifyMotis(values.url, values.rules, tests);
  })().catch((error: unknown) => { console.error(error instanceof Error ? error.message : 'Routing verification failed'); process.exitCode = 1; });
}
