import { SAO_PAULO_CITY } from '@metro/shared/cities';
import { ServiceAreaCatalog } from '../service-area-catalog';
import { RAIL_DATASETS } from './rail-datasets';
import { serviceAreas } from './service-areas';

const localHolidays = [
  {
    month: 1,
    day: 25,
    name: 'Aniversário da Cidade de São Paulo',
    type: 'local',
  },
  {
    month: 7,
    day: 9,
    name: 'Revolução Constitucionalista de 1932',
    type: 'local',
  },
] as const;

export const saoPaulo = {
  city: SAO_PAULO_CITY,
  localHolidays,
  railDatasets: RAIL_DATASETS,
  monorailLineIds: ['15', '17'],
  railRoutePrefixes: ['METRÔ', 'CPTM'],
  // Preserve existing collection names and their rebuild aliases.
  searchCollections: {
    busRoutes: 'metro-sptrans-gtfs-routes',
    busStops: 'metro-sptrans-gtfs-stops',
    railLines: 'metro-rail-lines',
    railStations: 'metro-rail-stations',
    bikeStations: 'metro-bike-stations',
  },
  estimatedFeedTags: ['sptrans', 'preferred', 'artesp'],
  bike: {
    discoveryUrl: 'https://saopaulo.publicbikesystem.net/customer/gbfs/v3.0/gbfs.json',
    currency: 'BRL',
    plans: {
      conventional: { weekday: '243', weekend: '231' },
      monthly: { base: '247-124', electric: '247-122' },
    },
    electric: { weekdayMinutes: 60, weekendMinutes: 120, maxMinutes: 120 },
  },
  areas: new ServiceAreaCatalog(SAO_PAULO_CITY.state.code, serviceAreas),
};
