import { Test } from '@nestjs/testing';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import {
  GraphQLSchemaBuilderModule,
  GraphQLSchemaFactory,
} from '@nestjs/graphql';
import { parse, validate } from 'graphql';
import { RoutingResolver } from './routing.resolver';
import { JourneyPlanInput, JourneyPreference } from './routing.graphql';
import { validateJourneyPlanInput } from './routing.validation';
import type { RoutingService } from './routing.service';

describe('journey request cancellation', () => {
  it('passes the Yoga request signal to the routing service', async () => {
    const plan = jest.fn().mockResolvedValue({ status: 'UNAVAILABLE' });
    const resolver = new RoutingResolver({ plan } as unknown as RoutingService);
    const controller = new AbortController();
    const input = new JourneyPlanInput();

    await resolver.planJourney(input, { signal: controller.signal });

    expect(plan).toHaveBeenCalledWith(input, controller.signal);
  });
});

describe('journey planning global validation pipe', () => {
  const request = {
    origin: { latitude: -23.6487101, longitude: -46.645451, label: 'Jabaquara' },
    destination: { latitude: -23.5360799, longitude: -46.4555099, label: 'Itaquera' },
    modes: ['BUS', 'RAIL'],
    preference: JourneyPreference.EARLIEST_ARRIVAL,
  };

  function transform(value: unknown) {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    });
    return pipe.transform(value, {
      type: 'body',
      metatype: JourneyPlanInput,
      data: 'request',
    });
  }

  it('accepts the Jabaquara–Itaquera request before service validation', async () => {
    const input = await transform(request);
    expect(input).toEqual(request);
    expect(validateJourneyPlanInput(input)).toMatchObject(request);
  });

  it('preserves an explicit departure time', async () => {
    const departureTime = new Date().toISOString();
    const input = await transform({ ...request, departureTime });
    expect(validateJourneyPlanInput(input).departureTime).toBe(departureTime);
  });

  it.each([
    { ...request, unexpected: true },
    { ...request, origin: { ...request.origin, unexpected: true } },
    { ...request, destination: { ...request.destination, unexpected: true } },
  ])('still rejects unknown input fields', async (value) => {
    await expect(transform(value)).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('journey planning GraphQL contract', () => {
  it('exposes typed locations, selected modes, preferences, legs, and rail guidance', async () => {
    const module = await Test.createTestingModule({
      imports: [GraphQLSchemaBuilderModule],
    }).compile();
    try {
      const schema = await module
        .get(GraphQLSchemaFactory)
        .create([RoutingResolver]);
      expect(
        validate(
          schema,
          parse(`
            query Plan($request: JourneyPlanInput!) {
              routingEnabled
              planJourney(request: $request) {
                status generatedAt warnings
                itineraries {
                  id startTime endTime duration transfers walkingDuration walkingDistance
                  legs {
                    id mode startTime endTime scheduledStartTime scheduledEndTime
                    duration distance realTime estimatedTimetable walkKind
                    routeId routeShortName routeLongName tripId headsign interlineWithPreviousLeg
                    busAlternatives {
                      id routeId tripId directionId routeShortName routeLongName
                      routeColor routeTextColor headsign startTime endTime
                      scheduledStartTime scheduledEndTime duration realTime estimatedTimetable
                    }
                    from { label latitude longitude stopId parentStopId stopCode platform level }
                    to { label latitude longitude stopId parentStopId stopCode platform level }
                    intermediateStops { label stopId parentStopId }
                    geometry { points precision }
                    steps { relativeDirection streetName distance fromLevel toLevel }
                    railGuidance {
                      lineCode stationCode stationName directionName disembarkingSide notice
                      suggestions {
                        featureId featureType label purpose carPositions doorPositions
                        positionLabel targetLineCode
                      }
                    }
                  }
                }
              }
            }
          `),
        ),
      ).toEqual([]);
    } finally {
      await module.close();
    }
  });
});
