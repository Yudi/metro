import { Service, inject } from '@angular/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { LoggerService } from '@metro/shared/api';
import {
  formatBusFare,
  getRailLineByCode,
  type BusFare,
} from '@metro/shared/utils';
import { Subscription } from 'rxjs';
import { Feature } from 'ol';
import { FeatureLike } from 'ol/Feature';
import { BikeStationsService } from '../../geography/bike-stations.service';
import { MapService } from './map.service';
import {
  VectorTileLayerService,
  VectorTileLayerType,
} from './vector-tiles/vector-tile-layer.service';
import { MapDetailsDialogService } from './map-details-dialog.service';
import { MapDisplayService } from './map-display.service';
import { MapSelectionService } from './map-selection.service';
import { MapStateService } from './map-state.service';
import { GeographyGraphQLService } from '../../geography/geography-graphql.service';
import { MapPanelService } from './map-panel/map-panel.service';
import { AnalyticsService } from '../../../shared/services/analytics.service';
import {
  BusVehicleDetailsComponent,
  BusVehicleDetails,
} from './bus-vehicle-details.component';

@Service()
export class MapFeatureInteractionService {
  private readonly snackBar = inject(MatSnackBar);
  private readonly mapState = inject(MapStateService);
  private readonly displayService = inject(MapDisplayService);
  private readonly logger = inject(LoggerService);
  private readonly mapService = inject(MapService);
  private readonly bikeStationsService = inject(BikeStationsService);
  private readonly vectorTileService = inject(VectorTileLayerService);
  private readonly detailsService = inject(MapDetailsDialogService);
  private readonly panelService = inject(MapPanelService);
  private readonly selectionService = inject(MapSelectionService);
  private readonly analytics = inject(AnalyticsService);
  private readonly geographyService = inject(GeographyGraphQLService, {
    optional: true,
  });

  private routeDetailsRequest = 0;
  private routeDetailsSubscription: Subscription | null = null;

  cancelPendingFeatureDetails(): void {
    this.routeDetailsRequest++;
    this.routeDetailsSubscription?.unsubscribe();
    this.routeDetailsSubscription = null;
  }

  handleFeatureSelection(feature: Feature | FeatureLike): void {
    this.cancelPendingFeatureDetails();
    const clusterMembers = this.getClusterMembers(feature as Feature);

    if (clusterMembers && clusterMembers.length > 1) {
      this.trackFeatureActivation('cluster');
      this.mapService.zoomToFeatures(clusterMembers);
      return;
    }

    const targetFeature =
      clusterMembers && clusterMembers.length === 1
        ? clusterMembers[0]
        : (feature as Feature);

    const properties = targetFeature.getProperties();
    this.mapService.focusFeature(targetFeature);

    if (properties['estimatedPosition'] === true) {
      this.trackFeatureActivation('estimated-rail-vehicle');
      this.showEstimatedVehicleInfo(properties);
    } else if (this.vectorTileService.isVectorTileFeature(feature)) {
      this.handleVectorTileFeatureSelection(feature);
      return;
    } else if (properties['vehicleId']) {
      this.trackFeatureActivation(
        typeof properties['lineCode'] === 'string' ? 'rail-vehicle' : 'bus-vehicle',
      );
      this.showVehicleInfo(properties);
    } else if (properties['stopId']) {
      this.trackFeatureActivation(
        properties['isSubwayStation'] === true ? 'rail-stations' : 'bus-stops',
      );
      this.detailsService.showRoutesForStop(properties['stopId'] as string);
    } else if (properties['type'] === 'bike_station') {
      const stationId = properties['stationId'] as string | undefined;
      if (stationId) {
        this.trackFeatureActivation('bike-stations');
        this.detailsService.showBikeStationDetails(stationId);
      }
    } else if (properties['routeId']) {
      this.trackFeatureActivation('bus-routes');
      this.showRouteDetails(properties['routeId'] as string, properties);
    } else if (properties['shapeId']) {
      this.trackFeatureActivation('route-shape');
      this.showShapeDetails(properties['shapeId'] as string);
    }
  }

  private handleVectorTileFeatureSelection(feature: FeatureLike): void {
    const layerType = this.vectorTileService.getFeatureLayerType(feature);
    if (layerType) this.trackFeatureActivation(layerType);

    switch (layerType) {
      case VectorTileLayerType.RAIL_STATIONS:
        this.handleSubwayStationClick(feature);
        break;
      case VectorTileLayerType.RAIL_ROUTES:
        this.handleSubwayRouteClick(feature);
        break;
      case VectorTileLayerType.BUS_STOPS:
        this.handleBusStopTileClick(feature);
        break;
      case VectorTileLayerType.BUS_ROUTES:
        this.handleBusRouteTileClick(feature);
        break;
      case VectorTileLayerType.BIKE_STATIONS:
        this.handleBikeStationTileClick(feature);
        break;
      default:
        this.logger.debug(
          'Unknown vector tile feature type',
          feature.getProperties(),
        );
    }
  }

  private trackFeatureActivation(kind: string): void {
    this.analytics.track('map-feature-activated', { kind });
  }

  private handleSubwayStationClick(feature: FeatureLike): void {
    const properties = feature.getProperties();
    this.logger.debug(
      'handleSubwayStationClick: raw feature properties',
      properties,
    );

    this.logger.debug('Feature property details:', {
      keys: Object.keys(properties),
      values: Object.entries(properties).map(([key, value]) => ({
        key,
        type: typeof value,
        isArray: Array.isArray(value),
        value: value,
      })),
    });

    const stationData = this.vectorTileService.extractRailStationData(feature);

    if (!stationData) {
      this.logger.error('Could not extract station data from feature', {
        allProperties: properties,
        propertyKeys: Object.keys(properties),
        geometryType: feature.getGeometry()?.getType(),
      });
      this.snackBar.open('Erro ao carregar dados da estação', 'Fechar', {
        duration: 3000,
      });
      return;
    }

    this.logger.debug('Subway station clicked (vector tile)', stationData);

    if (stationData.lines.length === 0) {
      this.logger.warn('Station has no lines', stationData);
    }

    this.detailsService.openSubwayStationDialog(stationData);
  }

  private handleSubwayRouteClick(feature: FeatureLike): void {
    const routeData = this.vectorTileService.extractRailRouteData(feature);

    if (!routeData) {
      this.logger.warn('Could not extract route data from feature');
      return;
    }

    this.logger.debug('Subway route clicked (vector tile)', routeData);

    let message = '';

    if (routeData.lineCode) {
      const lineName = routeData.name || `L${routeData.lineCode}`;
      message = `Linha: ${lineName}`;
    } else if (routeData.name) {
      message = `Linha: ${routeData.name}`;
    } else if (routeData.lineNumber) {
      message = `Linha: L${routeData.lineNumber}`;
    } else {
      message = `Linha ID: ${routeData.id}`;
    }

    this.snackBar.open(message, 'Fechar', { duration: 3000 });
  }

  private handleBusStopTileClick(feature: FeatureLike): void {
    const stopData = this.vectorTileService.extractBusStopData(feature);

    if (!stopData) {
      this.logger.warn('Could not extract bus stop data from vector tile');
      return;
    }

    this.detailsService.showRoutesForStop(stopData.stopId, {
      id: stopData.stopId,
      stopId: stopData.stopId,
      name: stopData.name,
      latitude: stopData.latitude,
      longitude: stopData.longitude,
      isSubwayStation: false,
      sourceAgency: stopData.sourceAgency,
      sourceId: stopData.sourceId,
      platformCode: stopData.platformCode,
      mergedStopIds: stopData.mergedStopIds,
    });
  }

  private handleBusRouteTileClick(feature: FeatureLike): void {
    const routeData = this.vectorTileService.extractBusRouteData(feature);

    if (!routeData) {
      this.logger.warn('Could not extract bus route data from vector tile');
      return;
    }

    const routeId = routeData.favoriteCode ?? routeData.routeId;
    const properties = {
      shortName: routeData.shortName,
      longName: routeData.longName,
      color: routeData.color,
      textColor: routeData.textColor,
      destination: routeData.destination,
      isCircular: routeData.isCircular,
      favoriteCode: routeData.favoriteCode,
      directionId: routeData.directionId,
    };

    if (!this.geographyService) {
      this.showRouteDetails(routeId, properties);
      return;
    }

    const request = this.routeDetailsRequest;
    this.routeDetailsSubscription = this.geographyService.getBusRoute(routeId).subscribe({
      next: (route) => {
        if (request !== this.routeDetailsRequest) return;
        this.showRouteDetails(route?.favoriteCode ?? routeId, {
          ...properties,
          sourceAgency: route?.sourceAgency,
          fares: route?.fares,
          destination: route?.destination ?? routeData.destination,
          isCircular: route?.isCircular ?? routeData.isCircular,
          directionId: route?.directionId ?? routeData.directionId,
          favoriteCode: route?.favoriteCode ?? routeData.favoriteCode,
        });
      },
      error: () => {
        if (request === this.routeDetailsRequest) this.showRouteDetails(routeId, properties);
      },
    });
  }

  private handleBikeStationTileClick(feature: FeatureLike): void {
    const clusterData =
      this.vectorTileService.extractBikeStationClusterData(feature);

    if (clusterData) {
      if (
        Number.isFinite(clusterData.latitude) &&
        Number.isFinite(clusterData.longitude)
      ) {
        const currentZoom = this.mapService.zoomLevel() ?? 12;
        const targetZoom = Math.min(18, currentZoom + 2);

        this.displayService.centerOn(
          [clusterData.longitude, clusterData.latitude],
          targetZoom,
        );
      }
      return;
    }

    const stationData = this.vectorTileService.extractBikeStationData(feature);

    if (!stationData) {
      this.logger.warn('Could not extract bike station data from vector tile');
      return;
    }

    const station = this.bikeStationsService.upsertStationSummary(stationData);
    this.mapState.setBikeStations(this.bikeStationsService.stations());
    this.detailsService.showBikeStationDetails(station.stationId);
  }

  private showVehicleInfo(properties: Record<string, unknown>): void {
    const vehicleId = String(properties['vehicleId'] || '');
    const lineCode = properties['lineCode'];
    if (typeof lineCode === 'string') {
      const lineNumber = Number(lineCode.replace(/^L/, ''));
      const lineName =
        getRailLineByCode(lineNumber)?.fullName ?? `Linha ${lineCode}`;
      this.panelService.openNotice({
        title: `Trem ${vehicleId}`,
        summary: lineName,
        icon: 'train',
      });
      return;
    }

    const routeShortName = String(properties['routeShortName'] || '');
    const destination = properties['destination'];
    const routeSummary = routeShortName
      ? `Linha ${routeShortName}`
      : 'Linha não informada';

    const data: BusVehicleDetails = {
      routeShortName,
      destination: typeof destination === 'string' ? destination.trim() : undefined,
      origin:
        typeof properties['origin'] === 'string'
          ? properties['origin'].trim()
          : undefined,
      isCircular: properties['isCircular'] === true,
      routeColor:
        typeof properties['routeColor'] === 'string'
          ? properties['routeColor']
          : undefined,
      routeTextColor:
        typeof properties['routeTextColor'] === 'string'
          ? properties['routeTextColor']
          : undefined,
      accessible:
        typeof properties['accessible'] === 'boolean'
          ? properties['accessible']
          : undefined,
      recordedAt:
        typeof properties['timestamp'] === 'string'
          ? properties['timestamp']
          : undefined,
    };

    this.panelService.openComponent({
      component: BusVehicleDetailsComponent,
      data,
      showSummary: false,
      initialSnap: 'half',
      title: `Ônibus ${vehicleId}`,
      summary:
        properties['isCircular'] === true
          ? `${routeSummary}, Circular`
          : typeof destination === 'string' && destination.trim()
          ? `${routeSummary}, sentido ${destination}`
          : routeSummary,
      icon: 'directions_bus',
    });
  }

  private showEstimatedVehicleInfo(properties: Record<string, unknown>): void {
    const lineCode = String(properties['lineCode'] || 'ferroviária');
    const destination = properties['destination'];
    const direction =
      typeof destination === 'string' && destination.trim()
        ? ` rumo a ${destination}`
        : '';
    const estimatedPositionDescription =
      properties['estimatedPositionDescription'];
    const position =
      typeof estimatedPositionDescription === 'string' &&
      estimatedPositionDescription.trim()
        ? `Posição estimada ${estimatedPositionDescription}.`
        : 'Localização estimada. A posição exibida pode diferir da posição real do trem.';

    this.panelService.openNotice({
      title: `Linha ${lineCode}${direction}`,
      summary: position,
      icon: 'train',
    });
  }

  private showRouteDetails(
    routeId: string,
    properties: Record<string, unknown>,
  ): void {
    const destination = properties['destination'];
    const routeName = properties['shortName']
      ? destination
        ? String(properties['shortName'])
        : `${properties['shortName']} - ${properties['longName']}`
      : properties['longName'] || routeId;
    const directionSuffix =
      properties['isCircular'] === true
        ? ', Circular'
        : typeof destination === 'string' && destination.trim()
        ? `, sentido ${destination.trim()}`
        : '';
    const fareLabel = this.getFareLabel(properties['fares']);
    const fareSuffix = fareLabel ? ` (tarifa ${fareLabel})` : '';

    this.snackBar
      .open(`Rota: ${routeName}${directionSuffix}${fareSuffix}`, 'Adicionar', {
        duration: 5000,
      })
      .onAction()
      .subscribe(() => {
        this.selectionService.addRouteToSelection(routeId, true);
      });
  }

  private getFareLabel(value: unknown): string | null {
    if (!Array.isArray(value)) {
      return null;
    }

    const fares = value.filter((fare): fare is BusFare => {
      if (!fare || typeof fare !== 'object') {
        return false;
      }

      const candidate = fare as Record<string, unknown>;
      return (
        typeof candidate['price'] === 'number' &&
        typeof candidate['currency'] === 'string'
      );
    });

    return fares.length > 0
      ? fares.map((fare) => formatBusFare(fare)).join(', ')
      : null;
  }

  private showShapeDetails(shapeId: string): void {
    this.snackBar.open(`Shape: ${shapeId}`, 'Close', { duration: 3000 });
  }

  private getClusterMembers(feature: Feature): Feature[] | null {
    const members = feature.get('features');
    if (!Array.isArray(members)) {
      return null;
    }

    return members as Feature[];
  }
}
