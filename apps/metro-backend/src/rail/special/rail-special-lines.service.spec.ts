import { RailSpecialLinesService } from './rail-special-lines.service';
import { RailSpecialStatusSourceLine } from '@metro/rail-integration-contracts';

describe('RailSpecialLinesService', () => {
  const service = new RailSpecialLinesService();

  it('uses the Sunday airport express interval on holidays', () => {
    const now = new Date('2026-10-12T07:05:00-03:00');
    const holiday = service.getSpecialLinesStatus([], now, { isHoliday: true });
    const weekday = service.getSpecialLinesStatus([], now, { isHoliday: false });
    expect(holiday.find((line) => line.code === 'EA')?.nextDepartures)
      .toEqual([{ label: 'Próxima partida', time: '07:30' }]);
    expect(weekday.find((line) => line.code === 'EA')?.nextDepartures)
      .toEqual([{ label: 'Próxima partida', time: '08:00' }]);
  });

  it('does not expose Expresso Linha 10 departures on São Paulo holidays', () => {
    const statuses = service.getSpecialLinesStatus(
      [],
      new Date('2026-07-09T07:00:00-03:00'),
      { isHoliday: true },
    );

    expect(statuses.find((line) => line.code === '10X')).toEqual(
      expect.objectContaining({
        statusCode: 'OperacaoEncerrada',
        isHoliday: true,
        nextDepartures: [],
      }),
    );
  });

  it('exposes Expresso Linha 10 departures during weekday peak service', () => {
    const statuses = service.getSpecialLinesStatus(
      [],
      new Date('2026-07-08T07:00:00-03:00'),
      { isHoliday: false },
    );

    expect(statuses.find((line) => line.code === '10X')).toEqual(
      expect.objectContaining({
        statusCode: 'OperacaoNormal',
        nextDepartures: expect.arrayContaining([
          { label: 'Santo André', time: '07:00' },
          { label: 'Tamanduateí', time: '07:10' },
          { label: 'Brás', time: '07:58' },
        ]),
      }),
    );
  });

  it('includes the last Brás-bound train after the last short trip', () => {
    const lines = service.getSpecialLinesStatus(
      [],
      new Date('2026-07-08T19:31:00-03:00'),
      { isHoliday: false },
    );
    expect(lines.find((line) => line.code === '10X')?.nextDepartures)
      .toEqual([{ label: 'Santo André', time: '19:32' }]);
  });

  it('uses an external Expresso Aeroporto disruption instead of the schedule', () => {
    const externalStatus: RailSpecialStatusSourceLine = {
      code: 'EA',
      statusCode: 'Paralisada',
      statusLabel: 'Operação Paralisada',
      statusColor: 'vermelho',
      description: 'Serviço temporariamente paralisado.',
    };

    const statuses = service.getSpecialLinesStatus(
      [],
      new Date('2026-07-08T07:00:00-03:00'),
      {},
      externalStatus,
    );

    expect(statuses.find((line) => line.code === 'EA')).toEqual(
      expect.objectContaining({
        statusCode: 'Paralisada',
        statusLabel: 'Operação Paralisada',
        nextDepartures: [],
        issues: [
          {
            code: 0,
            line: 'Expresso Aeroporto',
            description: 'Serviço temporariamente paralisado.',
          },
        ],
      }),
    );
  });

  it('opens Aeromóvel GRU from 04:00 every day', () => {
    for (const date of [
      '2026-07-08T04:00:00-03:00',
      '2026-07-11T04:00:00-03:00',
      '2026-07-12T04:00:00-03:00',
    ]) {
      const statuses = service.getSpecialLinesStatus([], new Date(date));

      expect(statuses.find((line) => line.code === 'GRU')).toEqual(
        expect.objectContaining({
          statusCode: 'OperacaoNormal',
          statusLabel: 'Aberto',
        }),
      );
    }
  });

  it('keeps Aeromóvel GRU closed before 04:00 on weekdays', () => {
    const statuses = service.getSpecialLinesStatus(
      [],
      new Date('2026-07-08T03:59:00-03:00'),
    );

    expect(statuses.find((line) => line.code === 'GRU')).toEqual(
      expect.objectContaining({
        statusCode: 'OperacaoEncerrada',
      }),
    );
  });
});
