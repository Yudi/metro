import { railRoutePatterns } from '../../cities/transit-city';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { QueryOptimizationService } from './query-optimization.service';
import { BusRoute, BusShape } from '../entities/geography.entity';
import { mapBusRoute, type BusRouteRow } from './bus-catalog.utils';

/**
 * Optimized Bus Route Service
 * Reduces N+1 queries by using JOINs and batch operations
 */
@Injectable()
export class BusRouteServiceOptimized {
  constructor(
    private prisma: PrismaService,
    private queryOptimization: QueryOptimizationService,
  ) {}

  async getBusRoute(id: string): Promise<BusRoute | null> {
    const route = await this.queryOptimization.findRouteByMultipleCriteria(id);

    if (!route) {
      return null;
    }

    return mapBusRoute(route);
  }

  async getMultipleBusRoutes(ids: string[]): Promise<BusRoute[]> {
    return this.queryOptimization.getRoutesById(ids);
  }

  async getSubwayRoutes(): Promise<BusRoute[]> {
    // Optimized query: Get routes and shapes in one go using JOIN
    const routesWithShapes = await this.prisma.$queryRaw<BusRouteRow[]>`
      SELECT DISTINCT ON (r.route_id)
        r.id,
        r.route_id,
        r.source_agency,
        r.source_id,
        r.route_short_name,
        r.route_long_name,
        r.route_type,
        r.route_color,
        r.route_text_color,
        t.shape_id,
        ST_AsGeoJSON(s.geom)::json->'coordinates' as coordinates
      FROM public."Gtfs_Route" r
      LEFT JOIN public."Gtfs_Trip" t ON r.route_id = t.route_id
      LEFT JOIN public."Gtfs_Shape" s ON t.shape_id = s.shape_id AND s.geom IS NOT NULL
      WHERE r.route_type IN (1, 2) OR r.route_id LIKE ANY(${railRoutePatterns}::text[])
      ORDER BY r.route_id, t.shape_id
    `;

    return routesWithShapes.map(mapBusRoute);
  }

  async getBusShape(shapeId: string): Promise<BusShape | null> {
    const result = await this.prisma.$queryRaw<
      Array<{
        coordinates: number[][];
      }>
    >`
      SELECT ST_AsGeoJSON(geom)::json->'coordinates' as coordinates
      FROM "public"."Gtfs_Shape"
      WHERE shape_id = ${shapeId}
      AND geom IS NOT NULL
    `;

    if (!result || result.length === 0) {
      return null;
    }

    return {
      id: shapeId,
      shapeId,
      geometry: {
        type: 'LineString',
        coordinates: result[0].coordinates,
      },
    };
  }

  async getRouteShapesForRoute(
    routeId: string,
  ): Promise<Array<{ shape_id: string; coordinates: number[][] }>> {
    return this.queryOptimization.getRouteShapesOptimized(routeId);
  }
}
