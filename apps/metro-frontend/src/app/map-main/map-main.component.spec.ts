import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { of } from 'rxjs';
import {
  FavoritesService,
  LoggerService,
  RailGraphqlService,
} from '@metro/shared/api';
import { emptyFavorites } from '@metro/shared/utils';
import { GeolocationService } from '@metro/shared/geolocation';
import { MapMainComponent } from './map-main.component';

import { BikeStationsService } from './geography/bike-stations.service';
import { RealtimeWebsocketService } from './realtime/realtime-websocket.service';
import { MapRealtimeStatusService } from './realtime/map-realtime-status.service';
import { RealtimeVehicleLayerService } from './realtime/realtime-vehicle-layer.service';
import { CptmVehicleLayerService } from './realtime/cptm-vehicle-layer.service';
import { UserLocationLayerService } from './components/map/user-location-layer.service';
import { RoutingAvailabilityService } from './routing/routing-availability.service';
import { AnalyticsService } from '../shared/services/analytics.service';

describe('Bus', () => {
  let component: MapMainComponent;
  let fixture: ComponentFixture<MapMainComponent>;
  beforeEach(async () => {
    const activatedRouteStub = {
      snapshot: { queryParamMap: convertToParamMap({}) },
      queryParamMap: of(convertToParamMap({})),
    } as Partial<ActivatedRoute>;

    await TestBed.configureTestingModule({
      imports: [MapMainComponent],
      providers: [
        {
          provide: MapRealtimeStatusService,
          useValue: {
            state: signal('idle'),
            tooltip: signal('Aguardando conexão em tempo real'),
          },
        },
        { provide: ActivatedRoute, useValue: activatedRouteStub },
        { provide: RoutingAvailabilityService, useValue: { fetchEnabled: () => of(false) } },
        {
          provide: BikeStationsService,
          useValue: {
            stations: () => [],
            refreshTick: () => 0,
            fetchedAt: signal<number | null>(null),
            mapRevision: signal<string | number | null>(null),
            activate: () => Promise.resolve(),
            disconnect: jest.fn(),
          },
        },
        {
          provide: FavoritesService,
          useValue: {
            favorites: signal({ ...emptyFavorites }).asReadonly(),
          },
        },
        {
          provide: RailGraphqlService,
          useValue: {
            fetchSpecialServices: () => of([]),
            specialServices: signal([]).asReadonly(),
          },
        },
        {
          provide: RealtimeWebsocketService,
          useValue: {
            connected: signal(false).asReadonly(),
            lastUpdateTimestamp: signal<number | null>(null).asReadonly(),
            vehiclePositions: signal(new Map()).asReadonly(),
            stopArrivals: signal(new Map()).asReadonly(),
            POLL_INTERVAL_MS: 30_000,
            subscribeToRoute: jest.fn(),
          },
        },
        {
          provide: RealtimeVehicleLayerService,
          useValue: {
            getLayer: () => null,
          },
        },
        {
          provide: CptmVehicleLayerService,
          useValue: {
            getLayer: () => null,
          },
        },
        {
          provide: GeolocationService,
          useValue: {
            permission: signal('prompt').asReadonly(),
            isDisabled: signal(false).asReadonly(),
            isRequesting: signal(false).asReadonly(),
          },
        },
        {
          provide: UserLocationLayerService,
          useValue: {
            addToMap: jest.fn(),
            stopTracking: jest.fn(),
            removeFromMap: jest.fn(),
            isVisible: signal(false),
          },
        },
        {
          provide: LoggerService,
          useValue: {
            debug: jest.fn(),
            info: jest.fn(),
            warn: jest.fn(),
            error: jest.fn(),
          },
        },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(MapMainComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });
  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('tracks the map layer settings and the visibility chosen by the user', () => {
    const track = jest.spyOn(TestBed.inject(AnalyticsService), 'track');
    const map: HTMLElement = fixture.nativeElement;
    map.querySelector<HTMLButtonElement>('button[aria-label="Camadas"]')?.click();
    fixture.detectChanges();

    const railRoutes = Array.from(map.querySelectorAll('mat-checkbox'))
      .find((checkbox) => checkbox.textContent?.includes('Linhas de trem'));
    const toggle = railRoutes?.querySelector<HTMLInputElement>('input');
    toggle?.click();
    fixture.detectChanges();
    toggle?.click();

    expect(track.mock.calls).toEqual([
      ['map-layer-settings-opened'],
      ['map-layer-toggled', { layer: 'rail-routes', visible: true }],
      ['map-layer-toggled', { layer: 'rail-routes', visible: false }],
    ]);
  });
});
