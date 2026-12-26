import type { RoutingItinerary } from '@metro/shared/routing-contracts';
import { TestBed } from '@angular/core/testing';
import { JourneyItineraryComponent } from './journey-itinerary.component';
import { JOURNEY_STORY_PLAN } from './routing.fixtures';

describe('JourneyItineraryComponent walking instructions', () => {
  it('separates a destination feature beyond the train from boardable car guidance', async () => {
    await TestBed.configureTestingModule({ imports: [JourneyItineraryComponent] }).compileComponents();
    const fixture = TestBed.createComponent(JourneyItineraryComponent);
    const itinerary = JSON.parse(JSON.stringify(JOURNEY_STORY_PLAN.itineraries[0])) as RoutingItinerary;
    const guidance = itinerary.legs.find((leg) => leg.railGuidance)?.railGuidance;
    if (!guidance) throw new Error('Rail guidance fixture required');
    guidance.suggestions[0].positionLabel = 'Após o último carro';
    guidance.suggestions[0].carPositions = [6];
    fixture.componentRef.setInput('itinerary', itinerary);
    fixture.detectChanges();
    const text = fixture.nativeElement.querySelector('.rail-guidance__suggestion').textContent;
    expect(text).toContain('Embarque no carro 6.');
    expect(text).toContain('Local do acesso no destino: Após o último carro.');
    expect(text).not.toContain('Posicione-se em');
    fixture.destroy();
  });

  it('labels contextual live predictions separately without changing itinerary times', async () => {
    await TestBed.configureTestingModule({ imports: [JourneyItineraryComponent] }).compileComponents();
    const fixture = TestBed.createComponent(JourneyItineraryComponent);
    const itinerary = JSON.parse(JSON.stringify(JOURNEY_STORY_PLAN.itineraries[0])) as RoutingItinerary;
    const bus = itinerary.legs.find((leg) => leg.mode === 'BUS');
    if (!bus) throw new Error('Bus fixture required');
    bus.liveInfo = {
      checkedAt: bus.startTime,
      nextArrivalTime: '2026-10-16T14:07:00-03:00',
      notice: 'A previsão não identifica a viagem programada nem altera os horários da rota.',
    };
    fixture.componentRef.setInput('itinerary', itinerary);
    fixture.detectChanges();
    const live = fixture.nativeElement.querySelector('.journey-live-info').textContent;
    expect(live).toContain('Consultado às 14:04');
    expect(live).toContain('Próxima chegada prevista no ponto: 14:07');
    expect(live).toContain('não identifica a viagem programada');
    expect(fixture.nativeElement.querySelector('.journey-leg__times').textContent).toContain('14:00 - 14:02');
    fixture.destroy();
  });

  it('uses walking locations and discloses bus choices after boarding details', async () => {
    await TestBed.configureTestingModule({ imports: [JourneyItineraryComponent] }).compileComponents();
    const fixture = TestBed.createComponent(JourneyItineraryComponent);
    fixture.componentRef.setInput('itinerary', JOURNEY_STORY_PLAN.itineraries[0]);
    fixture.componentRef.setInput('departureTime', '2026-10-15T23:00:00-03:00');
    fixture.detectChanges();

    const walks = Array.from(fixture.nativeElement.querySelectorAll('.journey-leg--walk')) as HTMLElement[];
    expect(walks.some((walk) => walk.textContent?.includes('Origem: plataforma'))).toBe(true);
    for (const walk of walks) {
      expect(walk.textContent).not.toContain('Embarque:');
      expect(walk.textContent).not.toContain('Desembarque:');
    }
    const choices = fixture.nativeElement.querySelector('details.journey-bus-alternatives') as HTMLDetailsElement;
    const stops = choices.closest('.journey-leg')?.querySelector('.journey-leg__stops');
    expect(choices.open).toBe(false);
    expect(choices.querySelector('summary')?.textContent).toContain('Serviços de ônibus');
    expect((stops?.compareDocumentPosition(choices) ?? 0) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(choices.querySelector('button')?.getAttribute('aria-label')).toContain('(+1)');
    fixture.destroy();
  });

  it('collapses a long grouped walk and retains real floor changes', async () => {
    await TestBed.configureTestingModule({
      imports: [JourneyItineraryComponent],
    }).compileComponents();

    const fixture = TestBed.createComponent(JourneyItineraryComponent);
    fixture.componentRef.setInput(
      'itinerary',
      JOURNEY_STORY_PLAN.itineraries[0],
    );
    fixture.detectChanges();

    const walkingDetails = Array.from(
      fixture.nativeElement.querySelectorAll('details.walk-instructions'),
    ) as HTMLDetailsElement[];
    const accessDirections = walkingDetails.find((details) =>
      details.querySelector('summary')?.textContent?.includes('8 trechos'),
    );

    expect(accessDirections).toBeDefined();
    expect(accessDirections?.open).toBe(false);

    const rows = accessDirections?.querySelectorAll('.walk-steps > li');
    expect(rows).toHaveLength(8);
    expect(rows?.[0].textContent).toContain('Continue por Avenida Bernardino de Campos');
    expect(rows?.[0].textContent).toContain('102 m');
    expect(accessDirections?.querySelectorAll('.walk-steps__levels')).toHaveLength(1);
    expect(
      accessDirections?.querySelector('.walk-steps__levels')?.textContent?.trim(),
    ).toBe('Nível 0 → 1');

    fixture.destroy();
  });
});
