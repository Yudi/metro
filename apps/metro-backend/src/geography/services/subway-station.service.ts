import { mapBusStop, type BusStopRow } from './bus-catalog.utils';
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { haversineDistanceKm } from '../../common/utils/geo-distance.util';
import { BusStop } from '../entities/geography.entity';
import { BusStopService } from './bus-stop.service';
import { railRoutePatterns, transitConfig } from '../../cities/transit-city';
import { normalizeStationName, shouldMergeStations } from '@metro/shared/utils';

@Injectable()
export class SubwayStationService {
  private readonly logger = new Logger(SubwayStationService.name);

  constructor(
    private prisma: PrismaService,
    private busStopService: BusStopService,
  ) {}

  async getSubwayStations(): Promise<BusStop[]> {
    this.logger.debug(
      'getSubwayStations called - using GTFS route relationships',
    );

    const stopData = await this.prisma.$queryRaw<BusStopRow[]>`
      SELECT DISTINCT s.id, s.stop_id, s.stop_name, s.stop_desc, s.stop_lat, s.stop_lon,
        s.source_agency, s.source_id, s.platform_code
      FROM public."Gtfs_Stop" s
      INNER JOIN public.stop_route_membership membership ON membership.stop_id = s.stop_id
      INNER JOIN public."Gtfs_Route" r ON r.route_id = membership.route_id
      WHERE r.route_type IN (1, 2) OR r.route_id LIKE ANY(${railRoutePatterns}::text[])
      ORDER BY s.stop_name
    `;

    const stopIdList = stopData.map((s) => s.stop_id);
    const stopRouteInfo =
      await this.busStopService.batchGetStopRouteInfo(stopIdList);

    const rawStations: BusStop[] = stopData.map((stop) => {
      const info = stopRouteInfo.get(stop.stop_id);
      return {
        ...mapBusStop(stop),
        isSubwayStation: true,
        agencies: info?.agencies,
        routeShortNames: info?.routeShortNames,
      };
    });

    // Merge stations with identical names (intermodal stations)
    const mergedStations = this.mergeIdenticalStations(
      rawStations,
      transitConfig.city.map.center.latitude,
      transitConfig.city.map.center.longitude,
    );

    return mergedStations;
  }

  private mergeIdenticalStations(
    stations: BusStop[],
    referenceLat: number,
    referenceLon: number,
  ): BusStop[] {
    // Group stations by flexible name matching
    const stationGroups = new Map<string, BusStop[]>();

    stations.forEach((station) => {
      const normalizedName = this.normalizeStationNameLocal(station.name);

      // Check if this station should be grouped with an existing group
      let groupKey: string | null = null;

      for (const [existingKey, existingGroup] of stationGroups.entries()) {
        const existingStation = existingGroup[0];
        if (shouldMergeStations(station.name, existingStation.name)) {
          groupKey = existingKey;
          break;
        }
      }

      // If no matching group found, create a new key. When the normalized name
      // is already in use by a non-mergeable station, disambiguate the key so
      // the stations remain separate.
      if (!groupKey) {
        groupKey = normalizedName;

        if (stationGroups.has(groupKey)) {
          let suffix = 2;
          while (stationGroups.has(`${normalizedName}::${suffix}`)) {
            suffix += 1;
          }
          groupKey = `${normalizedName}::${suffix}`;
        }
      }

      if (!stationGroups.has(groupKey)) {
        stationGroups.set(groupKey, []);
      }
      const group = stationGroups.get(groupKey);
      if (group) {
        group.push(station);
      }
    });

    const mergedStations: BusStop[] = [];

    stationGroups.forEach((group) => {
      if (group.length === 1) {
        // Single station, no merging needed
        mergedStations.push(group[0]);
      } else {
        // Multiple stations with same name - merge them

        // Find the station closest to reference coordinates
        const closestStation = group.reduce((closest, current) => {
          const closestDistance = haversineDistanceKm(
            closest.latitude,
            closest.longitude,
            referenceLat,
            referenceLon,
          );
          const currentDistance = haversineDistanceKm(
            current.latitude,
            current.longitude,
            referenceLat,
            referenceLon,
          );
          return currentDistance < closestDistance ? current : closest;
        });

        // Merge agencies from all stations in the group
        const allAgencies = new Set<string>();
        group.forEach((station) => {
          if (station.agencies && station.agencies.length > 0) {
            station.agencies.forEach((agency) => allAgencies.add(agency));
          }
        });

        // Merge routeShortNames from all stations in the group
        const allRouteShortNames = new Set<string>();
        group.forEach((station) => {
          if (station.routeShortNames && station.routeShortNames.length > 0) {
            station.routeShortNames.forEach((name) =>
              allRouteShortNames.add(name),
            );
          }
        });

        // Create merged station with combined agencies and routeShortNames
        const mergedStation: BusStop = {
          ...closestStation,
          agencies: Array.from(allAgencies).sort(),
          routeShortNames: Array.from(allRouteShortNames).sort(),
        };

        // Use the merged station as the representative
        mergedStations.push(mergedStation);
      }
    });

    return mergedStations;
  }

  /**
   * Normalizes a station name for comparison by removing common suffixes and trimming
   */
  private normalizeStationNameLocal(name: string): string {
    return normalizeStationName(name).toLowerCase();
  }
}
