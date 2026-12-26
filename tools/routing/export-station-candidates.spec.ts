import { describe, expect, it } from 'bun:test';
import { buildStationCandidates } from './export-station-candidates';
import type { StationCandidateRow } from './export-station-candidates';

const point: StationCandidateRow = { lineCode: 1, name: 'Paraíso', latitude: -23.575, longitude: -46.64, source: 'geosampa' };

describe('line-specific station candidates', () => {
  it('preserves separate line points even when the UI merges station names', () => {
    const result = buildStationCandidates([point, { ...point, lineCode: 2, latitude: -23.576 }]);
    expect(result.stations.filter((station) => station.name === 'Paraíso')).toHaveLength(2);
    expect(result.stations.find((station) => station.lineCode === 'L2')?.latitude).toBe(-23.576);
    expect(result.reviewedAt).toBeNull();
  });
  it('does not average ambiguous points or invent coordinates', () => {
    const result = buildStationCandidates([point, { ...point, longitude: -46.65 }]);
    expect(result.stations.some((station) => station.stationCode === 'PSO' && station.lineCode === 'L1')).toBe(false);
    expect(result.issues.find((issue) => issue.stationCode === 'PSO' && issue.lineCode === 'L1')?.reason).toContain('Ambiguous');
  });
  it('preserves exact public stop aliases and the selected public geometry source', () => {
    const result = buildStationCandidates([point, { ...point, source: 'sptrans', sourceStopId: 'public-1', latitude: -23.576 }]);
    expect(result.stations.find((station) => station.stationCode === 'PSO' && station.lineCode === 'L1')).toMatchObject({ latitude: point.latitude, publicStopIds: { sptrans: ['public-1'] } });
    expect(result.routes.flatMap((route) => route.publicRoutes).every((route) => route.directions.length === 0)).toBe(true);
  });
  it('rejects malformed coordinates and unmatched names from automatic candidates', () => {
    const result = buildStationCandidates([{ ...point, latitude: Number.NaN }, { ...point, name: 'Unknown platform' }]);
    expect(result.stations).toHaveLength(0);
    expect(result.unmatched).toHaveLength(2);
  });
});
