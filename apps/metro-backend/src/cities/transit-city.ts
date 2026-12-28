import { DEFAULT_CITY, type SupportedCityId, type TransitCity } from '@metro/shared/cities';
import type { RailLineDatasetConfig } from '../rail-import/config/rail-datasets.config';
import type { ServiceAreaCatalog } from './service-area-catalog';
import { saoPaulo } from './sp/sp.config';

export interface LocalHoliday {
  readonly month: number;
  readonly day: number;
  readonly name: string;
  readonly type: string;
}

interface CityConfiguration {
  readonly monorailLineIds: readonly string[];
  readonly railRoutePrefixes: readonly string[];
  readonly searchCollections: {
    readonly busRoutes: string;
    readonly busStops: string;
    readonly railLines: string;
    readonly railStations: string;
    readonly bikeStations: string;
  };
  readonly localHolidays: readonly LocalHoliday[];
  readonly railDatasets: readonly RailLineDatasetConfig[];
  readonly estimatedFeedTags: readonly string[];
  readonly bike: {
    readonly discoveryUrl: string;
    readonly currency: string;
    readonly plans: {
      readonly conventional: { weekday: string; weekend: string };
      readonly monthly: { base: string; electric: string };
    };
    readonly electric: { weekdayMinutes: number; weekendMinutes: number; maxMinutes: number };
  };
  readonly city: TransitCity;
  readonly areas: ServiceAreaCatalog;
}

const configurations: Record<SupportedCityId, CityConfiguration> = {
  [saoPaulo.city.id]: saoPaulo,
};

// One catalog per deployment until the underlying data stores are partitioned.
export const transitConfig = configurations[DEFAULT_CITY.id];

const busAgencies = transitConfig.city.busAgencies ?? [];
export const busAgencyIds = busAgencies.map((agency) => agency.id);
export const predictionAgencyIds = busAgencies.filter((agency) => agency.predictions).map((agency) => agency.id);
export const scheduledAgencyIds = busAgencies.filter((agency) => agency.scheduledDepartures).map((agency) => agency.id);
export const railRoutePatterns = transitConfig.railRoutePrefixes.map((prefix) => prefix + '%');
