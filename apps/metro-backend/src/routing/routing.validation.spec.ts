import { JourneyPreference, JourneyPlanInput } from './routing.graphql';
import { validateJourneyPlanInput } from './routing.validation';

const now = Date.parse('2026-10-16T12:00:00.000Z');

function request(overrides: Partial<JourneyPlanInput> = {}): JourneyPlanInput {
  return Object.assign(new JourneyPlanInput(), {
    origin: { latitude: -23.55, longitude: -46.63, label: 'Sé' },
    destination: {
      latitude: -23.56,
      longitude: -46.65,
      label: 'Paulista',
    },
    modes: ['BUS'],
    ...overrides,
  });
}

describe('journey input validation', () => {
  it('freezes the default departure instant and earliest-arrival preference', () => {
    expect(validateJourneyPlanInput(request(), now)).toMatchObject({
      departureTime: '2026-10-16T12:00:00.000Z',
      preference: JourneyPreference.EARLIEST_ARRIVAL,
      modes: ['BUS'],
    });
  });

  it('accepts an explicit ISO instant with its UTC offset', () => {
    expect(
      validateJourneyPlanInput(
        request({ departureTime: '2026-10-16T10:00:00-03:00' }),
        now,
      ).departureTime,
    ).toBe('2026-10-16T10:00:00-03:00');
  });

  it.each([
    [request({ origin: { latitude: 91, longitude: 0, label: 'Origem' } }), 'coordenadas'],
    [request({ modes: [] }), 'meio de transporte'],
    [request({ modes: ['COACH'] as never }), 'meios de transporte'],
    [request({ preference: 'FASTEST' as never }), 'preferência'],
    [request({ departureTime: '2026-10-16T10:00:00' }), 'fuso horário'],
    [request({ departureTime: '2026-02-30T10:00:00-03:00' }), 'fuso horário'],
    [request({ destination: { latitude: -23.5, longitude: -46.6, label: 'x'.repeat(121) } }), 'caracteres válidos'],
  ])('rejects invalid input with a safe Portuguese message', (input, message) => {
    expect(() => validateJourneyPlanInput(input, now)).toThrow(message);
  });

  it('rejects dates outside the planning horizon', () => {
    expect(() =>
      validateJourneyPlanInput(
        request({ departureTime: '2026-12-01T10:00:00-03:00' }),
        now,
      ),
    ).toThrow('próximos 30 dias');
  });
});
