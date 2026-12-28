import { CityContextService } from '@metro/shared/cities/angular';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { journeyBadgeColor, journeyTextColor } from './journey-colors';
import { STATUS_CODE_TO_LABEL } from '@metro/shared/utils';
import type {
  RoutingItinerary,
  RoutingLeg,
  RoutingPlace,
  RoutingRailGuidance,
} from '@metro/shared/routing-contracts';
import {
  formatRoutingDistance,
  formatRoutingDuration,
  formatRoutingStep,
  groupConsecutiveRoutingSteps,
  hasRoutingStepLevelChange,
  formatJourneyTime,
  getRoutingDataLabel,
  getRailSuggestionLabel,
  getRoutingLegModeLabel,
} from './routing.utils';

@Component({
  selector: 'app-journey-itinerary',
  imports: [MatButtonModule, MatIconModule],
  templateUrl: './journey-itinerary.component.html',
  styleUrl: './journey-itinerary.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class JourneyItineraryComponent {
  private readonly cityContext = inject(CityContextService);
  readonly itinerary = input.required<RoutingItinerary>();
  readonly departureTime = input<string | null>(null);
  readonly walkingSteps = computed(() => {
    const stepsByLegId = new Map<string, RoutingLeg['steps']>();
    for (const leg of this.itinerary().legs) {
      if (leg.mode === 'WALK') {
        stepsByLegId.set(leg.id, groupConsecutiveRoutingSteps(leg.steps));
      }
    }
    return stepsByLegId;
  });
  readonly originalItinerary = input<RoutingItinerary | null>(null);
  readonly selectedBusAlternatives = input<Readonly<Record<string, string>>>({});
  readonly busAlternativeSelect = output<{
    legId: string;
    alternativeId: string | null;
  }>();

  formatTime(value: string): string {
    return formatJourneyTime(value, this.departureTime() ?? this.itinerary().startTime, this.cityContext.city());
  }

  originalLeg(leg: RoutingLeg): RoutingLeg {
    return this.originalItinerary()?.legs.find((original) => original.id === leg.id) ?? leg;
  }

  busAlternativeLabel(
    routeShortName: string | undefined,
    startTime: string,
    endTime: string,
  ): string {
    const route = routeShortName ? `Ônibus ${routeShortName}` : 'Ônibus';
    return `${route}, ${this.formatTime(startTime)} a ${this.formatTime(endTime)}`;
  }

  isBusAlternativeSelected(legId: string, alternativeId: string | null): boolean {
    return (this.selectedBusAlternatives()[legId] ?? null) === alternativeId;
  }

  selectBusAlternative(legId: string, alternativeId: string | null): void {
    this.busAlternativeSelect.emit({ legId, alternativeId });
  }

  formatDuration(seconds: number): string {
    return formatRoutingDuration(seconds);
  }

  formatDistance(meters: number): string {
    return formatRoutingDistance(meters);
  }

  modeLabel(leg: RoutingLeg): string {
    return getRoutingLegModeLabel(leg);
  }

  dataLabel(leg: RoutingLeg): string {
    return getRoutingDataLabel(leg);
  }

  liveStatusLabel(status: string): string {
    return Object.prototype.hasOwnProperty.call(STATUS_CODE_TO_LABEL, status)
      ? STATUS_CODE_TO_LABEL[status as keyof typeof STATUS_CODE_TO_LABEL]
      : 'Confira o aviso de operação';
  }

  iconForLeg(leg: RoutingLeg): string {
    if (leg.mode === 'WALK') return 'directions_walk';
    return leg.mode === 'BUS' ? 'directions_bus' : 'subway';
  }

  readonly routeBadgeColor = journeyBadgeColor;
  readonly routeBadgeTextColor = journeyTextColor;

  placeDescription(place: RoutingPlace): string {
    const details = [
      place.platform ? `plataforma ${place.platform}` : '',
      place.level === undefined ? '' : `nível ${place.level}`,
    ].filter(Boolean);
    return details.join(', ');
  }

  boardingCarLabel(positions: readonly number[]): string {
    const cars = positions.filter((position) => Number.isInteger(position) && position > 0);
    return cars.length ? `Embarque ${cars.length === 1 ? 'no' : 'nos'} ${getRailSuggestionLabel(cars, 'carro').toLocaleLowerCase('pt-BR')}.` : '';
  }

  railGuidanceTitle(guidance: RoutingRailGuidance): string {
    return `Para desembarcar em ${guidance.stationName}`;
  }

  formatStep(step: RoutingLeg['steps'][number]): string {
    return formatRoutingStep(step);
  }

  showStepLevels(step: RoutingLeg['steps'][number]): boolean {
    return hasRoutingStepLevelChange(step);
  }

  disembarkingSideLabel(side: NonNullable<RoutingRailGuidance['disembarkingSide']>): string {
    switch (side) {
      case 'left':
        return 'lado esquerdo';
      case 'right':
        return 'lado direito';
      case 'both':
        return 'ambos os lados';
    }
  }
}
