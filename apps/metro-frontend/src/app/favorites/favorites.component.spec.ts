import { PLATFORM_ID, signal } from '@angular/core';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideHttpClient } from '@angular/common/http';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FavoritesService } from '@metro/shared/api';
import { emptyFavorites } from '@metro/shared/utils';
import { of, Subject } from 'rxjs';
import { BikeStationsService } from '../map-main/geography/bike-stations.service';
import { BusRouteGraphQL, GeographyGraphQLService } from '../map-main/geography/geography-graphql.service';
import { FavoritesComponent } from './favorites.component';

describe('FavoritesComponent', () => {
  let component: FavoritesComponent;
  let fixture: ComponentFixture<FavoritesComponent>;

  const favorites = signal({ ...emptyFavorites });
  let http: HttpTestingController;

  beforeEach(async () => {
    favorites.set({ ...emptyFavorites });
    const dashboardSelections = signal({
      railStationLines: {},
      busStopRoutes: {},
    });

    await TestBed.configureTestingModule({
      imports: [FavoritesComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: PLATFORM_ID,
          useValue: 'browser',
        },
        {
          provide: FavoritesService,
          useValue: {
            favorites: favorites.asReadonly(),
            dashboardSelections: dashboardSelections.asReadonly(),
            syncError: signal<string | null>(null).asReadonly(),
            removeFavorite: jest.fn(),
            migrateDashboardBusStopRoutes: jest.fn(),
            retryFailedFavoriteSync: jest.fn(),
            discardFailedFavoriteSync: jest.fn(),
            toggleDashboardRailStationLine: jest.fn(),
            toggleDashboardBusStopRoute: jest.fn(),
          },
        },
        {
          provide: BikeStationsService,
          useValue: {
            stations: () => [],
          },
        },
        {
          provide: GeographyGraphQLService,
          useValue: {
            getRoutesForStop: () => of([]),
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(FavoritesComponent);
    component = fixture.componentInstance;
    http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    http.expectOne('/api/graphql').flush({ data: { mergedRailStations: [] } });
  });

  afterEach(() => http.verify());

  it('ends each pending route preview independently on empty and failed responses', () => {
    const first = new Subject<BusRouteGraphQL[]>();
    const second = new Subject<BusRouteGraphQL[]>();
    jest.spyOn(TestBed.inject(GeographyGraphQLService), 'getRoutesForStop')
      .mockReturnValueOnce(first).mockReturnValueOnce(second);
    favorites.set({ ...emptyFavorites, busStop: ['a', 'b'] });
    fixture.detectChanges();
    http.expectOne('/api/graphql').flush({
      data: { multipleBusStops: [{ stopId: 'a', name: 'A' }, { stopId: 'b', name: 'B' }] },
    });
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;
    expect(page.querySelectorAll('app-skeleton')).toHaveLength(2);
    first.next([]);
    fixture.detectChanges();
    expect(page.querySelectorAll('app-skeleton')).toHaveLength(1);
    expect(page.textContent).toContain('Nenhuma linha disponível');
    second.error(new Error('offline'));
    fixture.detectChanges();
    expect(page.querySelector('app-skeleton')).toBeNull();
    expect(page.textContent).toContain('Linhas indisponíveis');
  });

  it('does not claim saved favorites are empty while loading or keep previews after failure', () => {
    favorites.set({ ...emptyFavorites, busStop: ['a'], busRoute: ['b'] });
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;
    expect(page.querySelectorAll('app-skeleton')).toHaveLength(2);
    expect(page.textContent).not.toContain('Nenhum ponto salvo');
    expect(page.querySelector('[aria-label="Linhas de ônibus favoritas"]')?.textContent).not.toContain('Nenhuma linha salva');
    http.expectOne('/api/graphql').error(new ProgressEvent('error'));
    fixture.detectChanges();
    expect(page.querySelector('app-skeleton')).toBeNull();
    expect(page.textContent).toContain('Linhas indisponíveis');
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
