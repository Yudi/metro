import { encodeRoutingCoordinates, routingGeometryCoordinates } from './routing.bus-path';
import { restoreWalkingConnectors, walkingDistanceMeters } from './routing.walk-connectors';

const from = { label: 'Origem', latitude: -23.5760443, longitude: -46.6417828 };
const to = { label: 'Destino', latitude: -23.573685, longitude: -46.641466 };
const snapped: [number, number][] = [[-23.575727, -46.641571], [-23.573698, -46.641426]];

describe('official MOTIS walking connectors', () => {
  it('restores both endpoint connectors and their distance without changing the source geometry', () => {
    const geometry = encodeRoutingCoordinates(snapped, 6);
    const original = geometry.points;
    const result = restoreWalkingConnectors(from, to, geometry, 239, []);
    const coordinates = result.geometry && routingGeometryCoordinates(result.geometry);
    expect(coordinates?.[0][0]).toBeCloseTo(from.latitude, 6);
    expect(coordinates?.[coordinates.length - 1][1]).toBeCloseTo(to.longitude, 6);
    expect(result.distance).toBeGreaterThan(walkingDistanceMeters([from.latitude, from.longitude], [to.latitude, to.longitude]));
    expect(result.steps).toHaveLength(2);
    expect(geometry.points).toBe(original);
    expect(result.invalid).toBeUndefined();
  });

  it('does not double count distance or add connectors repeatedly', () => {
    const first = restoreWalkingConnectors(from, to, encodeRoutingCoordinates(snapped, 6), 400, []);
    const second = restoreWalkingConnectors(from, to, first.geometry, first.distance, first.steps);
    expect(first.distance).toBe(400);
    expect(second).toEqual(first);
  });

  it('preserves complete paths and rejects implausibly distant snap points', () => {
    const geometry = encodeRoutingCoordinates([[from.latitude, from.longitude], [to.latitude, to.longitude]], 6);
    expect(restoreWalkingConnectors(from, to, geometry, 300, []).geometry).toBe(geometry);
    expect(restoreWalkingConnectors({ ...from, latitude: 0 }, to, geometry, 300, []).invalid).toBe(true);
  });
});
