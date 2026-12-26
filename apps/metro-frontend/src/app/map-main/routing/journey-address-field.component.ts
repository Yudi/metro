import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { MatAutocompleteModule } from '@angular/material/autocomplete';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { CityContextService } from '../../cities/city-context.service';
import { GeolocationService } from '@metro/shared/geolocation';
import type { RoutingLocation } from '@metro/shared/routing-contracts';
import { Observable, catchError, map, of, switchMap, tap, timer } from 'rxjs';
import { AddressSearchService } from '../components/address-search-dialog/address-search.service';
import type { AddressSearchResult } from '../components/address-search-dialog/address-search.service';

export type JourneyAddressControlValue = RoutingLocation | string;

export type JourneyAddressResolution =
  | { kind: 'resolved'; location: RoutingLocation }
  | { kind: 'ambiguous' }
  | { kind: 'empty' }
  | { kind: 'not-found' }
  | { kind: 'failed' };

function normalizeAddressText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

@Component({
  selector: 'app-journey-address-field',
  imports: [
    MatAutocompleteModule,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatProgressSpinnerModule,
    ReactiveFormsModule,
  ],
  templateUrl: './journey-address-field.component.html',
  styleUrl: './journey-address-field.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class JourneyAddressFieldComponent {
  readonly label = input.required<string>();
  readonly icon = input.required<string>();
  readonly control = input.required<FormControl<JourneyAddressControlValue>>();
  readonly requiredError = input('');
  readonly locationChange = output<RoutingLocation | null>();

  private readonly addressSearch = inject(AddressSearchService);
  private readonly cityContext = inject(CityContextService);
  private readonly geolocation = inject(GeolocationService);
  private readonly destroyRef = inject(DestroyRef);
  readonly results = signal<AddressSearchResult[]>([]);
  readonly isSearching = signal(false);
  readonly hasSearchError = signal(false);
  readonly showNoResults = signal(false);
  readonly resolutionCandidates = signal<AddressSearchResult[]>([]);
  readonly resolutionError = signal<'not-found' | 'failed' | null>(null);
  readonly resolutionMessage = computed(() => {
    if (this.resolutionError() === 'not-found') {
      return 'Não encontramos esse endereço. Confira o texto ou escolha uma sugestão.';
    }
    if (this.resolutionError() === 'failed') {
      return 'Não foi possível buscar esse endereço. Tente novamente.';
    }
    return '';
  });
  readonly errorId = computed(
    () => `journey-address-error-${this.label().toLocaleLowerCase('pt-BR')}`,
  );
  readonly describedBy = computed(() =>
    this.requiredError() || this.resolutionError() ? this.errorId() : null,
  );
  private readonly searchInput = viewChild<ElementRef<HTMLInputElement>>('searchInput');
  private readonly resolutionChoice = viewChild<unknown, ElementRef<HTMLButtonElement>>(
    'resolutionChoice', { read: ElementRef },
  );
  private latestSearchQuery = '';

  readonly displayLocation = (value: JourneyAddressControlValue | null): string =>
    typeof value === 'string' ? value : value?.label ?? '';

  constructor() {
    effect((onCleanup) => {
      const subscription = this.control().valueChanges
        .pipe(
          tap((value) => {
            this.hasSearchError.set(false);
            this.showNoResults.set(false);
            this.resolutionError.set(null);
            this.resolutionCandidates.set([]);
            if (typeof value !== 'string') {
              this.locationChange.emit(value);
              this.results.set([]);
              this.latestSearchQuery = '';
            } else {
              this.locationChange.emit(null);
            }
          }),
          switchMap((value) => {
            if (typeof value !== 'string' || value.trim().length < 3) {
              this.isSearching.set(false);
              this.results.set([]);
              this.latestSearchQuery = '';
              return of({ results: [], hasError: false, query: '' });
            }

            this.isSearching.set(true);
            const query = value.trim();
            // The delay is inside switchMap so editing cancels an older request immediately.
            return timer(250).pipe(
              switchMap(() => this.searchAddresses(query)),
              map((results) => ({ results, hasError: false, query })),
              catchError(() => of({ results: [], hasError: true, query })),
            );
          }),
          takeUntilDestroyed(this.destroyRef),
        )
        .subscribe(({ results, hasError, query }) => {
          const controlValue = this.control().value;
          this.isSearching.set(false);
          this.hasSearchError.set(hasError);
          this.results.set(results);
          this.latestSearchQuery = hasError ? '' : query;
          this.showNoResults.set(
            !hasError &&
              results.length === 0 &&
              typeof controlValue === 'string' &&
              controlValue.trim() === query &&
              query.length >= 3,
          );
        });
      onCleanup(() => subscription.unsubscribe());
    });
  }

  onInput(event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    // Material's form control already updates before this handler; this event only keeps
    // the listbox open while a user enters a new address.
    this.showNoResults.set(false);
    if (value.trim().length < 3) this.results.set([]);
  }

  focus(): void {
    this.searchInput()?.nativeElement.focus({ preventScroll: true });
  }

  focusResolutionChoice(): void {
    this.resolutionChoice()?.nativeElement.focus();
  }

  toLocation(result: AddressSearchResult): RoutingLocation {
    return {
      latitude: result.latitude,
      longitude: result.longitude,
      label: result.label,
    };
  }

  resolveCurrentValue(): Observable<JourneyAddressResolution> {
    const value = this.control().value;
    this.resolutionCandidates.set([]);
    this.resolutionError.set(null);

    if (typeof value !== 'string') {
      return of({ kind: 'resolved', location: value });
    }

    const query = value.trim();
    if (!query) return of({ kind: 'empty' });

    const results$ = this.latestSearchQuery === query && !this.hasSearchError()
      ? of(this.results())
      : this.searchAddresses(query);

    return results$.pipe(
      map((results) => {
        this.latestSearchQuery = query;
        this.results.set(results);
        this.hasSearchError.set(false);
        this.showNoResults.set(results.length === 0);

        if (results.length === 0) {
          this.resolutionError.set('not-found');
          return { kind: 'not-found' } as const;
        }

        const normalizedQuery = normalizeAddressText(query);
        const exactMatches = results.filter((result) =>
          normalizeAddressText(result.label) === normalizedQuery ||
          normalizeAddressText(`${result.label} ${result.description}`) === normalizedQuery,
        );
        const exactMatch = exactMatches.length === 1 ? exactMatches[0] : null;
        const soleMatch = results.length === 1 ? results[0] : null;
        const resolved = exactMatch ?? soleMatch;

        if (resolved) {
          return { kind: 'resolved', location: this.toLocation(resolved) } as const;
        }

        this.resolutionCandidates.set(results);
        return { kind: 'ambiguous' } as const;
      }),
      catchError(() => {
        this.latestSearchQuery = '';
        this.hasSearchError.set(true);
        this.resolutionError.set('failed');
        this.showNoResults.set(false);
        return of({ kind: 'failed' } as const);
      }),
    );
  }

  selectResolutionCandidate(result: AddressSearchResult): void {
    this.control().setValue(this.toLocation(result));
  }

  private searchAddresses(query: string) {
    const location = this.geolocation.location();
    const center = this.cityContext.city().map.center;
    const prioritizeLat = location?.latitude ?? center.latitude;
    const prioritizeLon = location?.longitude ?? center.longitude;
    return this.addressSearch.search(query, prioritizeLat, prioritizeLon);
  }
}
