import type { TransitServiceArea } from '@metro/shared/cities';
import type { BusFare } from '@metro/shared/utils';
import type { BusTerminalSummary } from '@metro/shared/bus-terminal-contracts';

export interface TypesenseRoute {
  serviceArea?: TransitServiceArea | null;
  favoriteCode?: string;
  destination?: string;
  isCircular?: boolean;
  directionId?: number;
  id: string;
  route_id: string;
  route_short_name: string;
  route_long_name: string;
  route_color: string;
  route_text_color: string;
  source?: 'gtfs' | 'rail';
  sourceAgency?: string;
  sourceId?: string;
  supportsRealtime?: boolean;
  fares?: BusFare[];
}

export interface TypesenseStop {
  serviceArea?: TransitServiceArea;
  id: string;
  stop_id: string;
  stop_name: string;
  stop_desc?: string;
  stop_lat: number;
  stop_lon: number;
  is_subway_station?: boolean;
  source?: 'gtfs' | 'gpkg' | 'bike';
  sourceAgency?: string;
  sourceId?: string;
  platformCode?: string;
  mergedStopIds?: string[];
  routes?: TypesenseRoute[];
}

export type TypesenseSearchResult =
  | { type: 'route'; document: TypesenseRoute }
  | { type: 'stop'; document: TypesenseStop }
  | { type: 'terminal'; document: BusTerminalSummary & { serviceArea?: TransitServiceArea } };

export interface TypesenseSearchResponse {
  success: boolean;
  query: string;
  results: TypesenseSearchResult[];
  total: number;
  message?: string;
}

export interface SearchGraphQLResultBase {
  __typename:
    | 'SearchBusRoute'
    | 'SearchBusStop'
    | 'SearchBusTerminal'
    | 'SearchRailLine'
    | 'SearchRailStation'
    | 'SearchBikeStation';
}

export interface SearchGraphQLBusRoute
  extends SearchGraphQLResultBase,
    Omit<TypesenseRoute, 'id'> {
  __typename: 'SearchBusRoute';
}

export interface SearchGraphQLBusStop extends SearchGraphQLResultBase {
  __typename: 'SearchBusStop';
  serviceArea?: TransitServiceArea | null;
  stop_id: string;
  stop_name: string;
  stop_desc?: string | null;
  stop_lat: number;
  stop_lon: number;
  routes?: TypesenseRoute[] | null;
  sourceAgency?: string | null;
  sourceId?: string | null;
  platformCode?: string | null;
  mergedStopIds?: string[] | null;
}

export interface SearchGraphQLBusTerminal
  extends SearchGraphQLResultBase, Omit<BusTerminalSummary, 'latitude' | 'longitude'> {
  __typename: 'SearchBusTerminal';
  serviceArea?: TransitServiceArea | null;
  terminalLatitude: number;
  terminalLongitude: number;
}

export interface SearchGraphQLRailLine extends SearchGraphQLResultBase {
  __typename: 'SearchRailLine';
  line_code: string;
  line_fullname: string;
}

export interface SearchGraphQLRailStation extends SearchGraphQLResultBase {
  __typename: 'SearchRailStation';
  station_code: string;
  station_name: string;
  station_aliases?: string[] | null;
  railLatitude?: number | null;
  railLongitude?: number | null;
}

export interface SearchGraphQLBikeStation extends SearchGraphQLResultBase {
  __typename: 'SearchBikeStation';
  station_id: string;
  station_name: string;
  bikeLatitude: number;
  bikeLongitude: number;
}

export type SearchGraphQLResult =
  | SearchGraphQLBusRoute
  | SearchGraphQLBusStop
  | SearchGraphQLBusTerminal
  | SearchGraphQLRailLine
  | SearchGraphQLRailStation
  | SearchGraphQLBikeStation;

export interface SearchGraphQLResponse {
  errors?: Array<{ message?: string }>;
  data?: {
    search?: SearchGraphQLResult[];
  };
}

export interface NearbyGraphQLResponse {
  errors?: Array<{ message?: string }>;
  data?: {
    nearbyStops?: SearchGraphQLResult[];
  };
}

export interface NearbyStopsResponse {
  success: boolean;
  stops: TypesenseStop[];
  center: { lat: number; lon: number };
  radius: number;
  message?: string;
}
