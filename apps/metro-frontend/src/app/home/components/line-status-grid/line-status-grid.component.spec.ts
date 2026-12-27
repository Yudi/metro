import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ApiService } from '@metro/shared/api';
import {
  EXPRESSO_LINHA_10_SCHEDULE,
  RAIL_LINES,
  RailLinesStatusResponse,
  SpecialRailLineStatus,
} from '@metro/shared/utils';
import { of } from 'rxjs';
import { LineDescriptionDialogComponent } from './line-description-dialog.component';
import { LineStatusGridComponent } from './line-status-grid.component';

describe('LineStatusGridComponent', () => {
  let component: LineStatusGridComponent;
  let fixture: ComponentFixture<LineStatusGridComponent>;
  let status: RailLinesStatusResponse;
  let dialogOpen: jest.Mock;

  function createSpecialLine(
    partial: Partial<SpecialRailLineStatus>,
  ): SpecialRailLineStatus {
    return {
      code: 'EA',
      colorName: 'Preto',
      colorHex: '#000000',
      line: 'Expresso Aeroporto',
      statusCode: 'OperacaoNormal',
      statusLabel: 'Operação Normal',
      statusColor: 'verde',
      nextDepartures: [],
      issues: [],
      ...partial,
    };
  }

  beforeEach(async () => {
    status = {
      lines: [],
      specialLines: [],
      specialInfoCards: [],
      lastUpdated: new Date(),
      success: true,
      errorMessage: null,
    };
    await TestBed.configureTestingModule({
      imports: [LineStatusGridComponent],
      providers: [
        {
          provide: ApiService,
          useValue: {
            getRailStatus: () => of(status),
          },
        },
      ],
    }).compileComponents();

    dialogOpen = jest.fn();
    fixture = TestBed.createComponent(LineStatusGridComponent);
    component = fixture.componentInstance;
    (
      component as unknown as {
        dialog: { open: jest.Mock };
      }
    ).dialog = { open: dialogOpen };
    fixture.detectChanges();
  });

  it('sizes the loading grid to the filtered services and replaces it on response', () => {
    const grid = fixture.nativeElement as HTMLElement;
    expect(grid.querySelectorAll('.line-card.skeleton')).toHaveLength(RAIL_LINES.length);
    expect(grid.querySelector('.updated .skeleton-time')).toBeTruthy();
    fixture.componentRef.setInput('lineCodes', [1, 2]);
    fixture.componentRef.setInput('specialLineCodes', ['EA']);
    fixture.detectChanges();
    expect(grid.querySelectorAll('.line-card.skeleton')).toHaveLength(3);

    fixture.componentRef.setInput('showSpecialServices', false);
    fixture.detectChanges();
    expect(grid.querySelectorAll('.line-card.skeleton')).toHaveLength(2);

    component.retryFetch();
    fixture.detectChanges();
    expect(grid.querySelector('.skeleton-bar')).toBeNull();
    expect(grid.textContent).toContain('Nenhuma linha para exibir');
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it.each([null, undefined, 8, {}, [], true, ''])(
    'renders a line with malformed or empty color name %p',
    (colorName) => {
      expect(component.formatLineName(colorName)).toBe('');
      status.lines = [
        {
          code: 5,
          // Simulate an API payload that does not match its declared type.
          colorName: colorName as unknown as string,
          colorHex: '#800080',
          line: 'Linha 5 - Lilás',
          statusCode: 'OperacaoNormal',
          statusLabel: 'Operação Normal',
          statusColor: 'verde',
          description: null,
        },
      ];
      component.retryFetch();

      expect(() => fixture.detectChanges()).not.toThrow();
      const card = fixture.nativeElement.querySelector(
        '.regular-grid .line-card',
      ) as HTMLElement;
      expect(card.textContent).toContain('5');
      expect(card.textContent).toContain('Normal');
    },
  );

  it('preserves formatting for valid accented color names', () => {
    expect(component.formatLineName('LILÁS')).toBe('Lilás');
  });

  it('shows PAESE below the line status and keeps its message in the dialog', () => {
    const line = {
      code: 1,
      colorName: 'Azul',
      colorHex: '#00529F',
      line: 'Linha 1 - Azul',
      statusCode: 'OperacaoNormal' as const,
      statusLabel: 'Operação Normal',
      statusColor: 'verde' as const,
      description: 'PAESE disponível entre as estações.',
    };
    status.lines = [line];
    component.retryFetch();
    fixture.detectChanges();

    const card = fixture.nativeElement.querySelector(
      '.regular-grid .line-card',
    ) as HTMLElement;
    expect(card.querySelectorAll('.status-badge')).toHaveLength(2);
    expect(card.querySelector('.paese-badge')?.textContent).toContain('PAESE');
    expect(card.querySelector('.paese-badge mat-icon')?.textContent).toContain(
      'directions_bus',
    );
    expect(component.isLineClickable(line)).toBe(true);

    card.click();
    expect(dialogOpen).toHaveBeenCalledWith(LineDescriptionDialogComponent, {
      data: expect.objectContaining({
        description: line.description,
        paese: true,
      }),
    });
  });

  it('should include issue-only lines only when they have a dashboard issue', () => {
    status.lines = [
      {
        code: 1,
        colorName: 'azul',
        colorHex: '#0000ff',
        line: 'Linha 1 - Azul',
        statusCode: 'OperacaoNormal',
        statusLabel: 'Operação Normal',
        statusColor: 'verde',
        description: null,
      },
      {
        code: 2,
        colorName: 'verde',
        colorHex: '#008000',
        line: 'Linha 2 - Verde',
        statusCode: 'OperacaoEncerrada',
        statusLabel: 'Operação Encerrada',
        statusColor: 'cinza',
        description: null,
      },
      {
        code: 3,
        colorName: 'vermelha',
        colorHex: '#ff0000',
        line: 'Linha 3 - Vermelha',
        statusCode: 'OperacaoParcial',
        statusLabel: 'Operação Parcial',
        statusColor: 'amarelo',
        description: 'Circulação parcial.',
      },
      {
        code: 4,
        colorName: 'amarela',
        colorHex: '#ffff00',
        line: 'Linha 4 - Amarela',
        statusCode: 'OperacaoNormal',
        statusLabel: 'Operação Normal',
        statusColor: 'verde',
        description: null,
      },
    ];

    fixture.componentRef.setInput('lineCodes', [1]);
    fixture.componentRef.setInput('issueLineCodes', [2, 3, 4]);
    component.retryFetch();
    fixture.detectChanges();

    expect(component.regularLines().map((line) => line.code)).toEqual([1, 3]);
  });

  it('opens the Expresso Linha 10 dialog with the hardcoded schedule groups', () => {
    component.specialLineClick(
      createSpecialLine({
        code: '10X',
        colorName: 'Turquesa',
        colorHex: '#00A3A4',
        line: 'Expresso Linha 10',
      }),
    );

    expect(dialogOpen).toHaveBeenCalledWith(LineDescriptionDialogComponent, {
      data: expect.objectContaining({
        title: '10X - Expresso Linha 10',
        description: 'Dias úteis, nos picos da manhã e da tarde.',
        scheduleSections: [
          expect.objectContaining({
            title: 'Santo André → Tamanduateí',
            times: EXPRESSO_LINHA_10_SCHEDULE.departures.santoAndre,
          }),
          expect.objectContaining({
            title: 'Tamanduateí → Santo André',
            times: EXPRESSO_LINHA_10_SCHEDULE.departures.tamanduatei,
          }),
        ],
      }),
    });
  });

  it('shows the next departure and opens the timetable for normal Expresso Aeroporto service', () => {
    status.specialLines = [
      createSpecialLine({
        nextDepartures: [{ label: 'Próxima partida', time: '08:00' }],
      }),
    ];
    component.retryFetch();
    fixture.detectChanges();

    const grid = fixture.nativeElement as HTMLElement;
    const card = grid.querySelector<HTMLElement>('.special-line');
    expect(card?.querySelector('.status-badge')).toBeNull();
    expect(card?.querySelector('.schedule-row')?.textContent).toContain(
      '08:00',
    );
    card?.click();

    expect(dialogOpen).toHaveBeenCalledWith(LineDescriptionDialogComponent, {
      data: expect.objectContaining({
        title: 'EA - Expresso Aeroporto',
        description: expect.stringContaining(
          'De segunda a sábado, partidas a cada 60 minutos',
        ),
        issues: [],
        details: [
          'As partidas seguem o horário programado e podem variar conforme condições operacionais.',
        ],
      }),
    });
  });

  it('opens the Aeromóvel GRU dialog with weekday and weekend operating windows', () => {
    component.specialLineClick(
      createSpecialLine({
        code: 'GRU',
        colorName: 'Azul',
        colorHex: '#186dbf',
        line: 'Aeromóvel GRU',
        statusLabel: 'Aberto',
      }),
    );

    expect(dialogOpen).toHaveBeenCalledWith(LineDescriptionDialogComponent, {
      data: expect.objectContaining({
        title: 'GRU - Aeromóvel GRU',
        details: expect.arrayContaining([
          expect.stringContaining(
            'De segunda a sexta, das 4h às 00h. Aos sábados e domingos, das 4h às 00h',
          ),
        ]),
      }),
    });
  });
});
