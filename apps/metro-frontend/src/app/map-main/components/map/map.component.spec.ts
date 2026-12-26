import { DEFAULT_CITY } from '@metro/shared/cities';
import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MapComponent } from './map.component';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { BehaviorSubject, of } from 'rxjs';
import { TestbedHarnessEnvironment } from '@angular/cdk/testing/testbed';
import { MatMenuHarness } from '@angular/material/menu/testing';
import { RoutingAvailabilityService } from '../../routing/routing-availability.service';
import { VectorTileLayerType } from './vector-tiles/vector-tile-layer.service';
import { MapOptions, MapService } from './map.service';
import { BikeStationsService } from '../../geography/bike-stations.service';
import {
  FavoritesService,
  LoggerService,
  RailGraphqlService,
} from '@metro/shared/api';
import { emptyFavorites } from '@metro/shared/utils';
import { GeolocationService } from '@metro/shared/geolocation';
import { RealtimeWebsocketService } from '../../realtime/realtime-websocket.service';
import { MapRealtimeStatusService } from '../../realtime/map-realtime-status.service';
import { RealtimeVehicleLayerService } from '../../realtime/realtime-vehicle-layer.service';
import { CptmVehicleLayerService } from '../../realtime/cptm-vehicle-layer.service';
import { UserLocationLayerService } from './user-location-layer.service';
import { JourneyPlannerSessionService } from '../../routing/journey-planner-session.service';

describe('MapComponent', () => {
  let component: MapComponent;
  let fixture: ComponentFixture<MapComponent>;
  let routingEnabled: BehaviorSubject<boolean>;

  it('hides both journey planner controls until routing is enabled', async () => {
    const map = fixture.nativeElement as HTMLElement;
    const options = await TestbedHarnessEnvironment.loader(fixture).getHarness(
      MatMenuHarness.with({ triggerText: /Opções/ }),
    );

    await options.open();
    expect(map.querySelector('.journey-planner-button')).toBeNull();
    expect(await options.getItems({ text: /Planejar rota/ })).toHaveLength(0);
    await component.openJourneyPlanner();
    expect(component.mapPanel.panel()).toBeNull();

    routingEnabled.next(true);
    fixture.detectChanges();

    expect(map.querySelector('.journey-planner-button')).not.toBeNull();
    expect(await options.getItems({ text: /Planejar rota/ })).toHaveLength(1);
  });

  it('ends the journey session when the map view is destroyed', () => {
    const session = TestBed.inject(JourneyPlannerSessionService);
    session.originControl.setValue('Draft address');
    session.hasSearched.set(true);

    fixture.destroy();

    expect(session.originControl.value).toBe('');
    expect(session.hasSearched()).toBe(false);
    expect(session.plan()).toBeNull();
  });

  beforeEach(async () => {
    routingEnabled = new BehaviorSubject(false);
    const activatedRouteStub = {
      snapshot: {
        queryParamMap: convertToParamMap({
          bike: 'true',
          lat: '-23.5505',
          lon: '-46.6333',
          zoom: '11',
        }),
      },
      queryParamMap: of(
        convertToParamMap({
          bike: 'true',
          lat: '-23.5505',
          lon: '-46.6333',
          zoom: '11',
        }),
      ),
    } as Partial<ActivatedRoute>;

    // Minimal mock to avoid network/HTTP in tests
    const mockBikeStationsService: Partial<BikeStationsService> = {
      stations: () => [],
      refreshTick: () => 0,
      fetchedAt: () => null,
      mapRevision: () => null,
      ensureStationDetails: jest.fn(),
      activate: () => Promise.resolve(),
      disconnect: jest.fn(),
    };

    await TestBed.configureTestingModule({
      imports: [MapComponent],
      providers: [
        {
          provide: MapRealtimeStatusService,
          useValue: {
            state: signal('idle'),
            tooltip: signal('Aguardando conexão em tempo real'),
          },
        },
        { provide: ActivatedRoute, useValue: activatedRouteStub },
        { provide: RoutingAvailabilityService, useValue: { fetchEnabled: () => routingEnabled } },
        { provide: BikeStationsService, useValue: mockBikeStationsService },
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

    // spy on centerOn before component init so we can observe the call
    const mapService = TestBed.inject(MapService);
    jest.spyOn(mapService, 'centerOn');

    fixture = TestBed.createComponent(MapComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('ignores map initialization after destruction', () => {
    jest.useFakeTimers();
    const mapService = TestBed.inject(MapService);
    const initializeMap = jest.spyOn(mapService, 'initializeMap');

    component.ngOnDestroy();
    (component as unknown as { initializeMap(): void }).initializeMap();
    jest.advanceTimersByTime(1_100);

    expect(initializeMap).not.toHaveBeenCalled();
    jest.useRealTimers();
  });

  it('applies ?bike=true to show the bike layer', () => {
    const mapService = TestBed.inject(MapService);
    expect(mapService.getVectorTileLayerService().isLayerVisible(VectorTileLayerType.BIKE_STATIONS)).toBe(
      true,
    );
  });

  it('keeps bikes toggleable and activates or disconnects their data service', () => {
    const tiles = TestBed.inject(MapService).getVectorTileLayerService();
    const bikes = TestBed.inject(BikeStationsService);
    const activate = jest.spyOn(bikes, 'activate');
    const disconnect = jest.spyOn(bikes, 'disconnect');
    expect(tiles.layerConfigs().find((layer) => layer.id === VectorTileLayerType.BIKE_STATIONS)?.toggleable).toBe(true);
    tiles.toggleLayer(VectorTileLayerType.BIKE_STATIONS);
    fixture.detectChanges();
    expect(tiles.isLayerVisible(VectorTileLayerType.BIKE_STATIONS)).toBe(false);
    expect(disconnect).toHaveBeenCalled();
    tiles.toggleLayer(VectorTileLayerType.BIKE_STATIONS);
    fixture.detectChanges();
    expect(tiles.isLayerVisible(VectorTileLayerType.BIKE_STATIONS)).toBe(true);
    expect(activate).toHaveBeenCalled();
  });

  it('applies lat/lon/zoom query params to center the map', () => {
    const mapService = TestBed.inject(MapService);
    expect(mapService.centerOn).toHaveBeenCalledWith(
      [-46.6333, -23.5505],
      DEFAULT_CITY.map.zoom,
    );
  });

  it('does not create duplicate maps when initializeMap is called multiple times', () => {
    const mapService = TestBed.inject(MapService);
    const options = {
      center: [
        DEFAULT_CITY.map.center.longitude,
        DEFAULT_CITY.map.center.latitude,
      ],
      zoom: DEFAULT_CITY.map.zoom,
      showControls: true,
      additionalLayers: [],
    } satisfies MapOptions;

    // component already initialized the map in ngAfterViewInit; call again
    mapService.initializeMap('ol-map-tab', options);
    mapService.initializeMap('ol-map-tab', options);

    const container = document.getElementById('ol-map-tab');
    expect(container).not.toBeNull();
    const canvases = container?.getElementsByTagName('canvas') ?? [];
    expect(canvases.length).toBe(1);

    // cleanup
    mapService.destroy();
  });

  describe('when only zoom param is provided', () => {
    beforeEach(async () => {
      TestBed.resetTestingModule();

      const activatedRouteStub = {
        snapshot: { queryParamMap: convertToParamMap({ zoom: '12' }) },
        queryParamMap: of(convertToParamMap({ zoom: '12' })),
      } as Partial<ActivatedRoute>;

      const mockBikeStationsService: Partial<BikeStationsService> = {
        stations: () => [],
        refreshTick: () => 0,
        fetchedAt: () => null,
        mapRevision: () => null,
        ensureStationDetails: jest.fn(),
        activate: () => Promise.resolve(),
        disconnect: jest.fn(),
      };

      await TestBed.configureTestingModule({
        imports: [MapComponent],
        providers: [
          {
            provide: MapRealtimeStatusService,
            useValue: {
              state: signal('idle'),
              tooltip: signal('Aguardando conexão em tempo real'),
            },
          },
          { provide: ActivatedRoute, useValue: activatedRouteStub },
          { provide: RoutingAvailabilityService, useValue: { fetchEnabled: () => routingEnabled } },
          { provide: BikeStationsService, useValue: mockBikeStationsService },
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

      const mapService = TestBed.inject(MapService);
      jest.spyOn(mapService, 'centerOn');

      const fixture = TestBed.createComponent(MapComponent);
      fixture.detectChanges();
    });

    it('applies zoom and uses the default center', () => {
      const mapService = TestBed.inject(MapService);
      expect(mapService.centerOn).toHaveBeenCalledWith(
        [DEFAULT_CITY.map.center.longitude, DEFAULT_CITY.map.center.latitude],
        12,
      );
    });
  });
});
