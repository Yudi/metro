import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { BreathingAnimationService } from '../../../shared/services/breathing-animation.service';
import {
  NextTrainWebsocketService,
  NextTrainArrival,
  StationTrainData,
} from '../../next-train-websocket.service';
import type { RailScheduledService } from '@metro/shared/utils';
import { formatScheduledRailTime } from '@metro/shared/utils';
import { NextTrainCardComponent } from './next-train-card.component';

type StationKey = `${string}:${string}`;

const stationData = signal<Map<StationKey, StationTrainData>>(new Map());

function createArrival(
  overrides: Partial<NextTrainArrival> = {},
): NextTrainArrival {
  return {
    destinationCode: 'RGS',
    destinationName: 'Rio Grande da Serra',
    trainCurrentStationName: '',
    arrivalTime: '12:10',
    isAtPlatform: false,
    isTrainStopped: null,
    ...overrides,
  };
}

describe('NextTrainCardComponent', () => {
  let component: NextTrainCardComponent;
  let fixture: ComponentFixture<NextTrainCardComponent>;

  beforeEach(async () => {
    stationData.set(new Map());

    await TestBed.configureTestingModule({
      imports: [NextTrainCardComponent],
      providers: [
        {
          provide: NextTrainWebsocketService,
          useValue: {
            connected: signal(true),
            lastUpdate: signal<number | null>(Date.now()),
            stationData: stationData.asReadonly(),
            subscribe: jest.fn(() => () => undefined),
          },
        },
        {
          provide: BreathingAnimationService,
          useValue: {
            breathingBrightness: signal(100),
            subscribe: jest.fn(() => () => undefined),
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(NextTrainCardComponent);
    fixture.componentRef.setInput('lineCode', 'L10');
    fixture.componentRef.setInput('stationCode', 'BAS');
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  function setStationData(
    lineCode: 'L4' | 'L9' | 'L10',
    stationCode: string,
    train: NextTrainArrival,
    scheduledServices?: RailScheduledService[],
  ): void {
    const key = `${lineCode}:${stationCode}` as StationKey;
    stationData.set(
      new Map([
        [
          key,
          {
            trains: [train],
            hasError: false,
            dataReceived: true,
            processing: false,
            operationClosed: false,
            outOfSchedule: false,
            scheduledServices,
          },
        ],
      ]),
    );
    fixture.componentRef.setInput('lineCode', lineCode);
    fixture.componentRef.setInput('stationCode', stationCode);
    fixture.detectChanges();
  }

  function setSnapshot(
    lineCode: 'L4' | 'L5' | 'L9' | 'L10',
    stationCode: string,
    data: Partial<StationTrainData> & Pick<StationTrainData, 'trains'>,
  ): void {
    const key = `${lineCode}:${stationCode}` as StationKey;
    stationData.set(
      new Map([
        [
          key,
          {
            hasError: false,
            dataReceived: true,
            processing: false,
            operationClosed: false,
            outOfSchedule: false,
            ...data,
          },
        ],
      ]),
    );
    fixture.componentRef.setInput('lineCode', lineCode);
    fixture.componentRef.setInput('stationCode', stationCode);
    fixture.detectChanges();
  }

  function createScheduledService(
    overrides: Partial<RailScheduledService> = {},
  ): RailScheduledService {
    return {
      destinationCode: 'VAG',
      destinationName: 'Varginha',
      originStationCode: 'OSA',
      originStationName: 'Osasco',
      nextDepartureAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      nextArrivalAt: new Date(Date.now() + 12 * 60_000).toISOString(),
      arrivalEstimated: true,
      intervalLabel: '5 min',
      followingDepartures: [],
      ...overrides,
    };
  }

  function renderedLocation(): string {
    return (
      fixture.nativeElement
        .querySelector('.train-location-status')
        ?.textContent?.trim() ?? ''
    );
  }

  it('uses the last passed station for null, in-transit, and departing statuses', () => {
    for (const trainPositionStatus of [
      null,
      'in_transit',
      'departing',
    ] as const) {
      expect(
        component.getTrainLocation(
          createArrival({
            trainPositionStatus,
            trainLastPassedStationName: 'Brás',
          }),
        ),
      ).toBe('Passou por Brás');
    }
  });

  it('keeps stronger position and current station data ahead of the fallback', () => {
    expect(
      component.getTrainLocation(
        createArrival({
          trainPositionStatus: 'approaching',
          trainLastPassedStationName: 'Brás',
        }),
      ),
    ).toBe('Chegando');
    expect(
      component.getTrainLocation(
        createArrival({
          trainPositionStatus: 'at_station',
          trainNearStationName: 'Juventus-Mooca',
          trainLastPassedStationName: 'Brás',
        }),
      ),
    ).toBe('Em Juventus-Mooca');
    expect(
      component.getTrainLocation(
        createArrival({
          isAtPlatform: true,
          trainPositionStatus: 'approaching',
          trainLastPassedStationName: 'Brás',
        }),
      ),
    ).toBe('');
    expect(
      component.getTrainLocation(
        createArrival({
          isTrainStopped: true,
          trainCurrentStationName: 'Juventus-Mooca',
          trainLastPassedStationName: 'Brás',
        }),
      ),
    ).toBe('Em Juventus-Mooca');
    expect(
      component.getTrainLocation(
        createArrival({
          isTrainStopped: false,
          trainCurrentStationName: 'Juventus-Mooca',
          trainLastPassedStationName: 'Brás',
        }),
      ),
    ).toBe('Partiu de Juventus-Mooca');
  });

  it('does not render empty station labels and keeps unknown metadata behavior', () => {
    expect(
      component.getTrainLocation(
        createArrival({ isTrainStopped: true, trainCurrentStationName: '' }),
      ),
    ).toBe('');
    expect(
      component.getTrainLocation(
        createArrival({ isTrainStopped: false, trainCurrentStationName: '  ' }),
      ),
    ).toBe('');

    fixture.componentRef.setInput('lineCode', 'L9');
    fixture.detectChanges();
    expect(
      component.getTrainLocation(
        createArrival({
          isAtPlatform: null,
          trainPositionStatus: null,
          trainLastPassedStationName: null,
        }),
      ),
    ).toBe('Previsto');
  });

  it.each([
    ['L10', 'MOC', 'RGS', 'Rio Grande da Serra', 'Brás'],
    ['L4', 'PIH', 'LUZ', 'Luz', 'Butantã'],
  ] as const)(
    'renders the fallback for %s payloads',
    (
      lineCode,
      stationCode,
      destinationCode,
      destinationName,
      trainLastPassedStationName,
    ) => {
      setStationData(
        lineCode,
        stationCode,
        createArrival({
          destinationCode,
          destinationName,
          trainLastPassedStationName,
        }),
      );

      expect(renderedLocation()).toBe(
        `Passou por ${trainLastPassedStationName}`,
      );
    },
  );

  it('updates the rendered location as fallback data is replaced or cleared', () => {
    setStationData(
      'L10',
      'MOC',
      createArrival({ trainLastPassedStationName: 'Brás' }),
    );
    expect(renderedLocation()).toBe('Passou por Brás');

    setStationData(
      'L10',
      'MOC',
      createArrival({
        trainPositionStatus: 'approaching',
        trainLastPassedStationName: null,
      }),
    );
    expect(renderedLocation()).toBe('Chegando');

    setStationData(
      'L10',
      'MOC',
      createArrival({
        trainPositionStatus: null,
        trainLastPassedStationName: null,
      }),
    );
    expect(renderedLocation()).toBe('');
  });

  it('renders the live location after processing data replaces the static state', () => {
    const key = 'L10:MOC' as StationKey;
    fixture.componentRef.setInput('lineCode', 'L10');
    fixture.componentRef.setInput('stationCode', 'MOC');
    stationData.set(
      new Map([
        [
          key,
          {
            trains: [],
            hasError: false,
            dataReceived: false,
            processing: true,
            operationClosed: false,
            outOfSchedule: false,
          },
        ],
      ]),
    );
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector('.next-train-prominent'),
    ).toBeNull();
    expect(
      fixture.nativeElement.querySelectorAll('.train-composition-card'),
    ).toHaveLength(2);

    stationData.set(
      new Map([
        [
          key,
          {
            trains: [
              createArrival({
                destinationCode: 'RGS',
                destinationName: 'Rio Grande da Serra',
                trainLastPassedStationName: 'Brás',
              }),
            ],
            hasError: false,
            dataReceived: true,
            processing: false,
            operationClosed: false,
            outOfSchedule: false,
          },
        ],
      ]),
    );
    fixture.detectChanges();

    expect(renderedLocation()).toBe('Passou por Brás');
    expect(fixture.nativeElement.querySelector('.loading-state')).toBeNull();
  });

  it('keeps static composition and door guidance visible when operation is closed', () => {
    stationData.set(
      new Map([
        [
          'L9:PIN',
          {
            trains: [],
            hasError: false,
            dataReceived: true,
            processing: false,
            operationClosed: true,
            outOfSchedule: false,
          },
        ],
      ]),
    );
    fixture.componentRef.setInput('lineCode', 'L9');
    fixture.componentRef.setInput('stationCode', 'PIN');
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector('.operation-closed-state'),
    ).not.toBeNull();
    expect(
      fixture.nativeElement.querySelectorAll('.train-composition-card'),
    ).toHaveLength(2);
    expect(
      fixture.nativeElement.querySelectorAll('.train-composition__feature'),
    ).not.toHaveLength(0);
  });

  it('shows a scheduled next train and interval when the completed snapshot has no live trains', () => {
    const service = createScheduledService({
      followingDepartures: [
        {
          departureAt: new Date(Date.now() + 17 * 60_000).toISOString(),
          arrivalAt: new Date(Date.now() + 24 * 60_000).toISOString(),
        },
        {
          departureAt: new Date(Date.now() + 29 * 60_000).toISOString(),
          arrivalAt: new Date(Date.now() + 36 * 60_000).toISOString(),
        },
        {
          departureAt: new Date(Date.now() + 41 * 60_000).toISOString(),
          arrivalAt: new Date(Date.now() + 48 * 60_000).toISOString(),
        },
      ],
    });

    setSnapshot('L9', 'HBR', {
      trains: [],
      scheduledServices: [service],
    });

    expect(
      fixture.nativeElement.querySelector('.schedule-indicator'),
    ).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.live-indicator')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Programação');
    expect(fixture.nativeElement.textContent).toContain(
      'Estimativa pela programação',
    );
    expect(fixture.nativeElement.textContent).toContain('a cada 5 min');
    expect(fixture.nativeElement.querySelectorAll('.train-chip')).toHaveLength(
      0,
    );
  });

  it('keeps live arrivals as the source of the prominent row when schedule data is also present', () => {
    setSnapshot('L9', 'HBR', {
      trains: [createArrival({ arrivalTime: '12:04' })],
      scheduledServices: [createScheduledService()],
    });

    expect(
      fixture.nativeElement.querySelector('.live-indicator'),
    ).not.toBeNull();
    expect(
      fixture.nativeElement.querySelector('.schedule-indicator'),
    ).toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain(
      'Estimativa pela programação',
    );
  });

  it('keeps static schedule times separate from live platform status', () => {
    fixture.componentRef.setInput('displayMode', 'schedule');
    setSnapshot('L9', 'HBR', {
      trains: [],
      scheduledServices: [createScheduledService()],
    });

    const table = fixture.nativeElement
      .querySelector('.scheduled-train')
      .closest('table') as HTMLTableElement;

    expect(table.textContent).toContain('Programado');
    expect(table.textContent).not.toContain('Agora');
    expect(table.textContent).not.toContain('Na plataforma');
    expect(table.textContent).not.toContain('Trem na plataforma');
  });

  it('shows live platform status instead of static schedules when live trains exist', () => {
    fixture.componentRef.setInput('displayMode', 'schedule');
    setSnapshot('L9', 'HBR', {
      trains: [createArrival({ isAtPlatform: true })],
      scheduledServices: [createScheduledService()],
    });

    const table = fixture.nativeElement.querySelector(
      '.train-schedule-table',
    ) as HTMLTableElement;

    expect(table.textContent).toContain('Agora');
    expect(table.textContent).toContain('Na plataforma');
    expect(table.querySelectorAll('.scheduled-train')).toHaveLength(0);
    expect(
      fixture.nativeElement.querySelector('.schedule-indicator'),
    ).toBeNull();
  });

  it.each([
    ['2026-10-16T16:52:30', ['16:54', '16:57', '16:59', '17:00', '17:03', '16:52'],
      ['16:52', '16:54', '16:57', '16:59', '17:00', '17:03']],
    ['2026-10-16T16:54:30', ['16:54', '16:57', '16:59', '17:00', '17:03', '16:52'],
      ['16:52', '16:54', '16:57', '16:59', '17:00', '17:03']],
    ['2026-10-16T23:59:30', ['00:03', '23:58', '00:01'],
      ['23:58', '00:01', '00:03']],
    ['2026-10-17T00:01:30', ['00:03', '23:58', '00:01'],
      ['23:58', '00:01', '00:03']],
  ])('orders L4 table arrivals chronologically at %s', (now, times, expected) => {
    jest.useFakeTimers().setSystemTime(new Date(now));
    try {
      fixture.componentRef.setInput('displayMode', 'schedule');
      setSnapshot('L4', 'PIH', {
        trains: times.map((arrivalTime) => createArrival({
          destinationCode: 'LUZ',
          destinationName: 'Luz',
          arrivalTime,
          trainPositionStatus: arrivalTime === expected[0] ? 'approaching' : null,
        })),
      });

      const table = fixture.nativeElement.querySelector(
        '.train-schedule-table__next',
      ).closest('table') as HTMLTableElement;
      expect(Array.from(table.querySelectorAll('tbody th'), (cell) =>
        cell.textContent?.trim(),
      )).toEqual(expected);
      expect(table.querySelector('tbody tr')?.textContent).toContain('Chegando');
    } finally {
      jest.useRealTimers();
    }
  });

  it('orders table arrivals by time even when a later train is at the platform', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-10-16T16:54:30'));
    try {
      fixture.componentRef.setInput('displayMode', 'schedule');
      setSnapshot('L4', 'PIH', {
        trains: [
          createArrival({
            destinationCode: 'LUZ',
            arrivalTime: '16:57',
            isAtPlatform: true,
          }),
          createArrival({ destinationCode: 'LUZ', arrivalTime: '16:52' }),
        ],
      });

      const direction = component.trainsByDirection()[0];
      expect(direction.nextTrain?.arrivalTime).toBe('16:52');
      expect(direction.followingTrains[0].arrivalTime).toBe('16:57');
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps empty direction tables visible without schedule data', () => {
    fixture.componentRef.setInput('displayMode', 'schedule');
    setSnapshot('L9', 'HBR', { trains: [] });

    const tables = fixture.nativeElement.querySelectorAll(
      '.train-schedule-table',
    ) as NodeListOf<HTMLTableElement>;

    expect(tables.length).toBeGreaterThan(0);
    for (const table of tables) {
      expect(table.querySelectorAll('tbody tr')).toHaveLength(1);
      expect(table.textContent).toContain('Nenhuma previsão em tempo real.');
    }
    expect(fixture.nativeElement.querySelector('.empty-state')).toBeNull();
  });

  it('replaces the empty row and single scheduled entry when live arrivals update', () => {
    fixture.componentRef.setInput('displayMode', 'schedule');
    const service = createScheduledService({
      followingDepartures: [
        {
          departureAt: new Date(Date.now() + 17 * 60_000).toISOString(),
          arrivalAt: new Date(Date.now() + 24 * 60_000).toISOString(),
        },
      ],
    });
    setSnapshot('L9', 'HBR', {
      trains: [],
      scheduledServices: [service],
    });

    const scheduledRow =
      fixture.nativeElement.querySelector('.scheduled-train');
    const table = scheduledRow.closest('table') as HTMLTableElement;
    expect(table.querySelectorAll('tbody tr')).toHaveLength(2);
    expect(table.textContent).toContain('Nenhuma previsão em tempo real.');
    expect(table.textContent).toContain('Programado');
    expect(
      fixture.nativeElement.querySelectorAll('.scheduled-train'),
    ).toHaveLength(1);

    setSnapshot('L9', 'HBR', {
      trains: [
        createArrival({
          destinationCode: 'VAG',
          destinationName: 'Varginha',
          isAtPlatform: true,
        }),
      ],
      scheduledServices: [service],
    });

    const liveTable = fixture.nativeElement
      .querySelector('.train-schedule-table__next')
      .closest('table') as HTMLTableElement;
    expect(liveTable.textContent).toContain('Na plataforma');
    expect(liveTable.querySelector('.train-schedule-table__empty')).toBeNull();
    expect(fixture.nativeElement.querySelector('.scheduled-train')).toBeNull();
  });

  it('distinguishes failed live predictions from an empty result in the table', () => {
    fixture.componentRef.setInput('displayMode', 'schedule');
    setSnapshot('L9', 'HBR', { trains: [], hasError: true });

    expect(
      fixture.nativeElement.querySelector('.train-schedule-table').textContent,
    ).toContain('Não foi possível obter previsões em tempo real.');
    expect(fixture.nativeElement.textContent).not.toContain(
      'Nenhuma previsão em tempo real.',
    );
  });

  it.each([
    ['loading', { dataReceived: false }],
    ['processing', { processing: true }],
    ['operation closed', { operationClosed: true }],
    ['out of schedule', { outOfSchedule: true }],
  ] as const)('does not report empty live predictions while %s', (_label, flags) => {
    fixture.componentRef.setInput('displayMode', 'schedule');
    setSnapshot('L9', 'HBR', {
      trains: [],
      scheduledServices: [createScheduledService()],
      ...flags,
    });

    expect(fixture.nativeElement.textContent).not.toContain(
      'Nenhuma previsão em tempo real.',
    );
  });

  it('does not report empty live predictions before receiving station data', () => {
    fixture.componentRef.setInput('displayMode', 'schedule');
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).not.toContain(
      'Nenhuma previsão em tempo real.',
    );
  });

  it('does not report empty live predictions while disconnected', () => {
    fixture.componentRef.setInput('displayMode', 'schedule');
    setSnapshot('L9', 'HBR', { trains: [] });
    TestBed.inject(NextTrainWebsocketService).connected.set(false);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).not.toContain(
      'Nenhuma previsão em tempo real.',
    );
  });

  it('does not report empty live predictions for schedule-only lines', () => {
    fixture.componentRef.setInput('displayMode', 'schedule');
    setSnapshot('L5', 'CAP', {
      trains: [],
      scheduledServices: [createScheduledService()],
    });

    expect(
      fixture.nativeElement.querySelector('.scheduled-train'),
    ).not.toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain(
      'Nenhuma previsão em tempo real.',
    );
  });

  it('does not report an empty snapshot for an unused direction when live trains exist', () => {
    fixture.componentRef.setInput('displayMode', 'schedule');
    setSnapshot('L9', 'HBR', {
      trains: [createArrival({
        destinationCode: 'VAG',
        destinationName: 'Varginha',
      })],
    });

    expect(
      fixture.nativeElement.querySelector('.train-schedule-table__next'),
    ).not.toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain(
      'Nenhuma previsão em tempo real.',
    );
  });

  it('prefers a measured direction headway over the scheduled interval', () => {
    setSnapshot('L9', 'HBR', {
      trains: [],
      scheduledServices: [createScheduledService()],
      headway: [
        {
          direction: 'Varginha',
          averageSeconds: 7 * 60,
          sampleCount: 8,
        },
      ],
    });

    expect(fixture.nativeElement.textContent).toContain('a cada 7 min');
    expect(fixture.nativeElement.textContent).not.toContain('a cada 5 min');
  });

  it.each([
    ['loading', { dataReceived: false }],
    ['processing', { dataReceived: false, processing: true }],
    ['operation closed', { operationClosed: true }],
    ['out of schedule', { outOfSchedule: true }],
  ] as const)('does not show stale schedule data while %s', (_label, flags) => {
    setSnapshot('L9', 'HBR', {
      trains: [],
      scheduledServices: [createScheduledService()],
      ...flags,
    });

    expect(
      fixture.nativeElement.querySelector('.schedule-indicator'),
    ).toBeNull();
    expect(fixture.nativeElement.querySelector('.scheduled-train')).toBeNull();
  });

  it('uses the full date for a schedule gap beyond tomorrow', () => {
    const value = formatScheduledRailTime(
      '2026-09-14T07:00:00Z',
      'America/Sao_Paulo',
      new Date('2026-09-11T22:00:00Z'),
    );

    expect(value).toContain('14/09');
    expect(value).not.toContain('Amanhã');
  });
});
