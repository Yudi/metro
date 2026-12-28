import { rankRoutingItineraries } from '@metro/shared/routing-contracts';
import {
  decodeRoutingGeometry,
  formatRoutingDistance,
  formatRoutingDuration,
  formatRoutingStep,
  groupConsecutiveRoutingSteps,
  hasRoutingStepLevelChange,
  formatJourneyDateTimeInput,
  formatJourneyClock,
  formatJourneyTime,
  getRoutingDataLabel,
  getItineraryCoordinates,
  journeyDateTimeToIso,
} from './routing.utils';
import { JOURNEY_STORY_PLAN } from './routing.fixtures';

describe('routing.utils', () => {
  it('uses the selected city for input, departure and day rollover', () => {
    const city = { timeZone: 'America/Manaus', locale: 'pt-BR' };
    const reference = '2026-10-17T03:30:00Z';
    expect(formatJourneyDateTimeInput(new Date(reference), city)).toBe('2026-10-16T23:30');
    expect(journeyDateTimeToIso('2026-10-16T23:30', city)).toBe('2026-10-17T03:30:00.000Z');
    expect(formatJourneyTime('2026-10-17T04:10:00Z', reference, city)).toBe('00:10 (+1)');
  });

  it('marks later service days without repeating calendar dates', () => {
    const requested = '2026-10-17T02:30:00Z'; // 16 October, 23:30 in São Paulo.
    expect(formatJourneyTime('2026-10-17T02:39:00Z', requested)).toBe('23:39');
    expect(formatJourneyTime('2026-10-17T04:14:00Z', requested)).toBe('01:14 (+1)');
    expect(formatJourneyTime('2026-10-17T08:00:00Z', requested)).toBe('05:00 (+1)');
    expect(formatJourneyTime('2026-10-18T08:00:00Z', requested)).toBe('05:00 (+2)');
    expect(formatJourneyTime('2027-01-01T08:00:00Z', '2027-01-01T02:30:00Z'))
      .toBe('05:00 (+1)');
    expect(formatJourneyTime('2026-10-16T17:04:00Z', '2026-10-19T17:00:00Z'))
      .toBe('14:04');
  });

  it('decodes Google encoded latitude/longitude points using the returned precision', () => {
    expect(
      decodeRoutingGeometry({
        points: '_p~iF~ps|U_ulLnnqC_mqNvxq`@',
        precision: 5,
      }),
    ).toEqual([
      [-120.2, 38.5],
      [-120.95, 40.7],
      [-126.453, 43.252],
    ]);
  });

  it('ignores malformed or unsupported encoded paths', () => {
    expect(decodeRoutingGeometry({ points: '??', precision: 5 })).toEqual([]);
    expect(decodeRoutingGeometry({ points: '?', precision: 5 })).toEqual([]);
    expect(decodeRoutingGeometry({ points: '??', precision: 9 })).toEqual([]);
  });

  it('converts São Paulo wall-clock input into a UTC instant', () => {
    expect(journeyDateTimeToIso('2026-10-16T12:30')).toBe(
      '2026-10-16T15:30:00.000Z',
    );
    expect(journeyDateTimeToIso('2026-02-30T12:30')).toBeNull();
    expect(journeyDateTimeToIso('2026-10-16T25:30')).toBeNull();
  });

  it('formats the planner time input and trip times in São Paulo time', () => {
    expect(formatJourneyClock('2026-10-16T15:30:00.000Z')).toBe('12:30');
    expect(formatJourneyDateTimeInput(new Date('2026-10-16T15:30:00.000Z')))
      .toBe('2026-10-16T12:30');
  });

  it('formats durations and distances in scan-friendly units', () => {
    expect(formatRoutingDuration(3_600)).toBe('1 h');
    expect(formatRoutingDuration(3_660)).toBe('1 h 1 min');
    expect(formatRoutingDistance(760)).toBe('760 m');
    expect(formatRoutingDistance(1_250)).toBe('1,3 km');
  });

  it('uses explicit route geometry and only the emitted endpoints for map framing', () => {
    const coordinates = getItineraryCoordinates(JOURNEY_STORY_PLAN.itineraries[0]);
    expect(coordinates[0]).toEqual([
      JOURNEY_STORY_PLAN.itineraries[0].legs[0].from.longitude,
      JOURNEY_STORY_PLAN.itineraries[0].legs[0].from.latitude,
    ]);
    expect(coordinates.at(-1)).toEqual([
      JOURNEY_STORY_PLAN.itineraries[0].legs.at(-1)?.to.longitude,
      JOURNEY_STORY_PLAN.itineraries[0].legs.at(-1)?.to.latitude,
    ]);
    expect(coordinates.length).toBeGreaterThan(2);
  });

  it('translates walking directions and ranks only returned alternatives', () => {
    expect(
      formatRoutingStep({
        relativeDirection: 'SLIGHTLY_LEFT',
        streetName: 'Rua Augusta',
        distance: 80,
      }),
    ).toBe('Vire levemente à esquerda por Rua Augusta');
    expect(
      rankRoutingItineraries(
        JOURNEY_STORY_PLAN.itineraries,
        'LESS_WALKING',
      )[0].id,
    ).toBe('story:less-walking');
  });

  it('groups same-street continuation fragments and preserves total distance', () => {
    const steps = [
      {
        relativeDirection: 'CONTINUE',
        streetName: 'Rua São Bento',
        distance: 9,
      },
      {
        relativeDirection: 'continue',
        streetName: 'rua Sa\u0303o  Bento ',
        distance: 54,
      },
      {
        relativeDirection: 'CONTINUE',
        streetName: 'Rua Santo Amaro',
        distance: 8,
      },
      {
        relativeDirection: 'CONTINUE',
        streetName: 'RUA SÃO BENTO',
        distance: 2,
      },
    ];

    const grouped = groupConsecutiveRoutingSteps(steps);

    expect(grouped).toEqual([
      { ...steps[0], distance: 63 },
      steps[2],
      steps[3],
    ]);
    expect(grouped.reduce((total, step) => total + step.distance, 0)).toBe(73);
  });

  it('groups adjacent unnamed continuations without borrowing a neighboring street name', () => {
    const steps = [
      { relativeDirection: 'CONTINUE', streetName: '', distance: 1 },
      { relativeDirection: 'CONTINUE', streetName: '  ', distance: 2 },
      { relativeDirection: 'CONTINUE', streetName: 'Rua do Carmo', distance: 6 },
      { relativeDirection: 'CONTINUE', streetName: '', distance: 3 },
      { relativeDirection: 'CONTINUE', streetName: '', distance: 4 },
    ];

    const grouped = groupConsecutiveRoutingSteps(steps);

    expect(grouped.map(({ streetName, distance }) => [streetName.trim(), distance]))
      .toEqual([['', 3], ['Rua do Carmo', 6], ['', 7]]);
    expect(grouped.reduce((total, step) => total + step.distance, 0)).toBe(16);
  });

  it('keeps turns and vertical access as separate walking instructions', () => {
    const steps = [
      { relativeDirection: 'CONTINUE', streetName: 'Rua Augusta', distance: 10 },
      { relativeDirection: 'LEFT', streetName: 'Rua Augusta', distance: 2 },
      { relativeDirection: 'CONTINUE', streetName: 'Rua Augusta', distance: 8 },
      { relativeDirection: 'ELEVATOR', streetName: '', distance: 12 },
      { relativeDirection: 'CONTINUE', streetName: 'Rua Augusta', distance: 5 },
    ];

    expect(groupConsecutiveRoutingSteps(steps)).toEqual(steps);
  });

  it('keeps real level changes separate and hides equal floor values', () => {
    const steps = [
      {
        relativeDirection: 'CONTINUE',
        streetName: 'Avenida Bernardino de Campos',
        distance: 9,
        fromLevel: 0,
        toLevel: 0,
      },
      {
        relativeDirection: 'CONTINUE',
        streetName: 'Avenida Bernardino de Campos',
        distance: 54,
        fromLevel: 0,
        toLevel: 1,
      },
      {
        relativeDirection: 'CONTINUE',
        streetName: 'Avenida Bernardino de Campos',
        distance: 8,
        fromLevel: 1,
        toLevel: 1,
      },
    ];

    const grouped = groupConsecutiveRoutingSteps(steps);

    expect(grouped).toEqual(steps);
    expect(grouped.map(hasRoutingStepLevelChange)).toEqual([false, true, false]);
    expect(grouped.reduce((total, step) => total + step.distance, 0)).toBe(71);
  });

  it('preserves a known floor boundary even when neither fragment includes vertical instructions', () => {
    const steps = [
      { relativeDirection: 'CONTINUE', streetName: 'Acesso à estação', distance: 10, fromLevel: 0, toLevel: 0 },
      { relativeDirection: 'CONTINUE', streetName: 'Acesso à estação', distance: 20, fromLevel: 1, toLevel: 1 },
    ];
    expect(groupConsecutiveRoutingSteps(steps)).toEqual(steps);
  });

  it('labels walking time as estimated and preserves transit timetable provenance', () => {
    const legs = JOURNEY_STORY_PLAN.itineraries[0].legs;
    const walk = legs.find((leg) => leg.mode === 'WALK');
    if (!walk) throw new Error('The story itinerary needs a walking leg');

    expect(getRoutingDataLabel(walk)).toBe('Tempo estimado');
    expect(getRoutingDataLabel({
      ...walk,
      mode: 'BUS',
      realTime: true,
      estimatedTimetable: false,
    })).toBe('Tempo real');
    expect(getRoutingDataLabel({
      ...walk,
      mode: 'RAIL',
      realTime: false,
      estimatedTimetable: true,
    })).toBe('Horários estimados');
    expect(getRoutingDataLabel({
      ...walk,
      mode: 'BUS',
      realTime: false,
      estimatedTimetable: false,
    })).toBe('Horário publicado');
  });
});
