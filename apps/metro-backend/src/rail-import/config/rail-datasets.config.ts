import { transitConfig } from '../../cities/transit-city';

export type RailDatasetSource = 'geosampa' | 'sptrans';

export interface RailLineDatasetConfig {
  readonly lineCode: number;
  readonly source: RailDatasetSource;
  readonly gtfsRouteIds: readonly string[];
  /** Add missing stations without changing the selected source's geometry. */
  readonly supplementalStationNames?: readonly string[];
}

export const RAIL_DATASETS = transitConfig.railDatasets;

/** Bump when station matching behavior changes. */
export const RAIL_DATASET_SIGNATURE = `v1:${JSON.stringify(RAIL_DATASETS)}`;
