import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { FavoritesService } from '@metro/shared/api';
import { BIKE_STATION_FULL, BIKE_STATION_LOADING } from '@metro/storybook-mocks';
import { BikeStationDialogComponent } from './bike-station-dialog.component';
import { MAP_PANEL_REF } from '../map/map-panel/map-panel-ref';
import type { BikeStation } from '../map/map.types';

describe('BikeStationDialogComponent availability', () => {
  const closeDialog = jest.fn();
  const closePanel = jest.fn();

  beforeEach(() => { jest.clearAllMocks(); });

  function render(station: BikeStation, panel = false) {
    TestBed.configureTestingModule({
      imports: [BikeStationDialogComponent],
      providers: [
        { provide: MAT_DIALOG_DATA, useValue: { station } },
        { provide: MatDialogRef, useValue: { close: closeDialog } },
        { provide: MAP_PANEL_REF, useValue: panel ? { close: closePanel } : null },
        { provide: FavoritesService, useValue: { isFavorite: () => false } },
      ],
    });
    const fixture = TestBed.createComponent(BikeStationDialogComponent);
    fixture.detectChanges();
    return fixture;
  }

  it('does not turn summary placeholders into zero bikes or return spaces', () => {
    const fixture = render(BIKE_STATION_LOADING);
    const counts = fixture.nativeElement.querySelectorAll('.availability-count');
    expect(counts).toHaveLength(2);
    for (const count of counts) {
      expect(count.querySelector('.skeleton-number')).toBeTruthy();
      expect(count.textContent.trim()).toBe('');
    }
    expect(fixture.nativeElement.textContent).toContain('Consultando disponibilidade');
    expect(fixture.nativeElement.textContent).not.toContain('Sem vagas agora');
  });

  it('shows pickup suspension even when bikes are physically present', () => {
    const fixture = render({ ...BIKE_STATION_FULL, isRenting: false });
    expect(fixture.nativeElement.textContent).toContain('Retiradas suspensas');
    expect(fixture.nativeElement.querySelector('.availability-count').textContent.trim()).toBe('—');
    expect(fixture.nativeElement.querySelector('.vehicle-section')).toBeNull();
    expect(fixture.componentInstance.returnSuspended()).toBe(false);
  });

  it('distinguishes a full station from suspended returns', () => {
    const fixture = render({ ...BIKE_STATION_FULL, numDocksAvailable: 0 });
    expect(fixture.nativeElement.querySelectorAll('.availability-count')[1].textContent.trim()).toBe('0');
    fixture.componentInstance.updateStation({ ...BIKE_STATION_FULL, isReturning: false });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Devoluções suspensas');
    expect(fixture.componentInstance.pickupSuspended()).toBe(false);
  });

  it('blocks both operations when the station is not installed', () => {
    const fixture = render({ ...BIKE_STATION_FULL, isInstalled: false });
    expect(fixture.componentInstance.pickupSuspended()).toBe(true);
    expect(fixture.componentInstance.returnSuspended()).toBe(true);
  });

  it('keeps the last known availability and labels a failed refresh', () => {
    const fixture = render({ ...BIKE_STATION_FULL, detailsError: true });
    expect(fixture.nativeElement.textContent).toContain('Não foi possível atualizar.');
    expect(fixture.nativeElement.querySelector('.availability-count').textContent.trim()).toBe('7');
  });
  it('opens pricing only from the availability count, not the bike-type label', () => {
    const fixture = render(BIKE_STATION_FULL);
    const root: HTMLElement = fixture.nativeElement;
    const label = root.querySelector<HTMLElement>('.vehicle-type');
    const toggle = root.querySelector<HTMLButtonElement>('.vehicle-count');
    const pricing = root.querySelector<HTMLElement>('.vehicle-pricing');

    if (!label || !toggle || !pricing) {
      throw new Error('Expected bike type, availability toggle, and pricing details');
    }
    expect(pricing.hidden).toBe(true);
    label.click();
    fixture.detectChanges();
    expect(pricing.hidden).toBe(true);
    toggle.click();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.getAttribute('aria-controls')).toBe(pricing.id);
    expect(pricing.hidden).toBe(false);
    expect(pricing.textContent).toContain('R$ 6,90');
    toggle.click();
    fixture.detectChanges();
    expect(pricing.hidden).toBe(true);
    expect(root.textContent).not.toContain('·');
  });

  it('places favorite and close in the standalone heading and selection in the footer', () => {
    const fixture = render(BIKE_STATION_FULL);
    const root: HTMLElement = fixture.nativeElement;
    expect(root.querySelector('.bike-heading .favorite-button')).not.toBeNull();
    root.querySelector<HTMLButtonElement>('[aria-label="Fechar detalhes"]')?.click();
    expect(closeDialog).toHaveBeenCalledWith(undefined);
    root.querySelector<HTMLButtonElement>('.bike-actions button')?.click();
    expect(closeDialog).toHaveBeenLastCalledWith({ action: 'select', stationId: BIKE_STATION_FULL.stationId });
  });

  it('delegates favorite and close to the map shell and selects through its handle', () => {
    const fixture = render(BIKE_STATION_FULL, true);
    const root: HTMLElement = fixture.nativeElement;
    expect(root.querySelector('.bike-heading')).toBeNull();
    expect(root.querySelector('.favorite-button')).toBeNull();
    root.querySelector<HTMLButtonElement>('.bike-actions button')?.click();
    expect(closePanel).toHaveBeenCalledWith({ action: 'select', stationId: BIKE_STATION_FULL.stationId });
    expect(closeDialog).not.toHaveBeenCalled();
  });

  it('keeps only favorite when embedded in an existing selection', () => {
    const fixture = render(BIKE_STATION_FULL);
    fixture.componentRef.setInput('embedded', true);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    expect(root.querySelector('.bike-heading .favorite-button')).not.toBeNull();
    expect(root.querySelector('[aria-label="Fechar detalhes"]')).toBeNull();
    expect(root.querySelector('.bike-actions')).toBeNull();
  });

});
