import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { FavoritesService } from '@metro/shared/api';
import { CityContextService } from '@metro/shared/cities/angular';
import { EXPRESSO_LINHA_10_SCHEDULE } from '@metro/shared/utils';
import { LineDescriptionDialogComponent } from './line-description-dialog.component';

describe('Expresso Linha 10 timetable', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-07-08T10:00:00Z') });
    TestBed.configureTestingModule({
      imports: [LineDescriptionDialogComponent],
      providers: [
        { provide: MatDialogRef, useValue: {} },
        { provide: FavoritesService, useValue: {} },
        { provide: CityContextService, useValue: {} },
        {
          provide: MAT_DIALOG_DATA,
          useValue: {
            title: '10X - Expresso Linha 10',
            scheduleSections: EXPRESSO_LINHA_10_SCHEDULE.routes,
          },
        },
      ],
    });
  });

  afterEach(() => jest.useRealTimers());

  it.each([
    ['2026-07-08T12:00:00Z', 'Manhã'],
    ['2026-07-08T12:01:00Z', 'Tarde'],
    ['2026-07-08T18:54:00Z', 'Tarde'],
    ['2026-07-08T22:32:00Z', 'Tarde'],
    ['2026-07-08T22:33:00Z', 'Manhã'],
    ['2026-07-11T20:00:00Z', 'Manhã'],
  ])('selects the expected period at %s', (time, period) => {
    jest.setSystemTime(new Date(time));
    const fixture = TestBed.createComponent(LineDescriptionDialogComponent);
    fixture.detectChanges();
    const dialog: HTMLElement = fixture.nativeElement;
    expect(dialog.querySelector('.schedule-section .departure-time')?.textContent?.trim())
      .toBe(period === 'Tarde' ? '16:30' : '06:00');
  });

  it('opens on Manhã during a holiday afternoon', () => {
    jest.setSystemTime(new Date('2026-07-09T20:00:00Z'));
    TestBed.overrideProvider(MAT_DIALOG_DATA, {
      useValue: {
        title: '10X - Expresso Linha 10',
        scheduleSections: EXPRESSO_LINHA_10_SCHEDULE.routes,
        isHoliday: true,
      },
    });
    const fixture = TestBed.createComponent(LineDescriptionDialogComponent);
    fixture.detectChanges();
    const dialog: HTMLElement = fixture.nativeElement;
    expect(dialog.querySelector('.schedule-section .departure-time')?.textContent?.trim()).toBe('06:00');
  });

  it('keeps past times and highlights the next departure on each route', () => {
    jest.setSystemTime(new Date('2026-07-08T20:15:00Z'));
    const fixture = TestBed.createComponent(LineDescriptionDialogComponent);
    fixture.detectChanges();
    const dialog: HTMLElement = fixture.nativeElement;
    const times = (selector: string) =>
      Array.from(dialog.querySelectorAll(selector), (time) => time.textContent?.trim());

    expect(times('.departure-time')).toHaveLength(26);
    expect(times('.past-departure .departure-time')).toContain('17:10');
    expect(times('.next-departure .departure-time')).toEqual([
      '17:30', '17:32', '17:20', '17:55',
    ]);
  });

  it('changes the São Caetano stop and Brás departures with the period', () => {
    const fixture = TestBed.createComponent(LineDescriptionDialogComponent);
    const dialog: HTMLElement = fixture.nativeElement;
    const route = (title: string) =>
      Array.from(dialog.querySelectorAll('section')).find(
        (section) => section.querySelector('h3')?.textContent === title,
      )?.textContent;

    fixture.detectChanges();
    expect(route('Santo André → Tamanduateí')).toContain('Com parada em São Caetano');
    expect(route('Brás → Santo André')).toContain('05:58');
    expect(dialog.querySelectorAll('li')).toHaveLength(20);

    dialog.querySelectorAll<HTMLButtonElement>('mat-button-toggle button')[1].click();
    fixture.detectChanges();
    expect(route('Santo André → Tamanduateí')).toContain('Sem paradas intermediárias');
    expect(route('Brás → Santo André')).toContain('Com paradas em Tamanduateí e São Caetano');
    expect(route('Brás → Santo André')).toContain('15:55');
    expect(route('Santo André → Brás')).toContain('19:32');
    expect(dialog.querySelectorAll('li')).toHaveLength(26);
  });
});
