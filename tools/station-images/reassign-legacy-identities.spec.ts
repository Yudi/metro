import { describe, expect, it } from 'bun:test';
import {
  parseAssignments,
  planLegacyReassignments,
  type ImageAssignment,
} from './reassign-legacy-identities';

const catalog = [
  { name: 'Lapa (linha 7)', lines: ['Rubi'] },
  { name: 'Lapa (linha 8)', lines: ['Diamante'] },
  { name: 'Água Branca (linha 6)', lines: ['Laranja'] },
  { name: 'Água Branca (linha 7)', lines: ['Rubi'] },
  { name: 'Bresser-Mooca (linha 3)', lines: ['Vermelha'] },
  { name: 'Juventus-Mooca (linha 10)', lines: ['Turquesa'] },
  { name: 'Luz', lines: ['Azul', 'Amarela'] },
];

function image(overrides: Partial<ImageAssignment> = {}): ImageAssignment {
  return {
    key: 'station-images/rail/legacy.avif',
    stationIdentity: 'lapa',
    position: 0,
    lineIds: [],
    isDefault: true,
    ...overrides,
  };
}

describe('legacy station image reassignment', () => {
  it('uses existing line scopes and distinct station names without touching interchanges', () => {
    const plan = planLegacyReassignments([
      image({ lineIds: ['7'] }),
      image({ key: 'station-images/rail/bresser.avif', stationIdentity: 'bressermooca' }),
      image({ key: 'station-images/rail/juventus.avif', stationIdentity: 'juventusmooca' }),
      image({ key: 'station-images/rail/luz.avif', stationIdentity: 'luz' }),
    ], catalog);

    expect(plan.unresolved).toEqual([]);
    expect(plan.changes.map((change) => change.stationIdentity)).toEqual([
      'bressermoocalinha3', 'juventusmoocalinha10', 'lapalinha7',
    ]);
  });

  it('requires a reviewed choice for unscoped or conflicting legacy photos', () => {
    const plan = planLegacyReassignments([
      image(),
      image({ key: 'station-images/rail/conflict.avif', stationIdentity: 'aguabranca', lineIds: ['6', '7'] }),
    ], catalog);

    expect(plan.changes).toEqual([]);
    expect(plan.unresolved).toHaveLength(2);
    expect(plan.unresolved[0]?.candidates).toEqual(['aguabrancalinha6', 'aguabrancalinha7']);
    expect(plan.unresolved[1]?.candidates).toEqual(['lapalinha7', 'lapalinha8']);
  });

  it('appends to existing target positions and preserves one default', () => {
    const images = [
      image({ key: 'station-images/rail/existing.avif', stationIdentity: 'lapalinha7', position: 4 }),
      image({ lineIds: ['7', '8'], position: 2 }),
      image({ key: 'station-images/rail/other.avif', lineIds: ['7'], position: 3 }),
    ];
    const plan = planLegacyReassignments(images, catalog, {
      'station-images/rail/legacy.avif': 'lapalinha7',
    });

    expect(plan.unresolved).toEqual([]);
    expect(plan.changes.map((change) => [change.position, change.isDefault])).toEqual([
      [5, false], [6, false],
    ]);
    expect(plan.changes[0]).toMatchObject({
      lineIds: ['7'], previousLineIds: ['7', '8'], previousPosition: 2, previousIsDefault: true,
    });
    expect(images[1]?.lineIds).toEqual(['7', '8']);
  });

  it('retains only the first legacy default when the target has no default', () => {
    const plan = planLegacyReassignments([
      image({ key: 'station-images/rail/second.avif', stationIdentity: 'bressermooca', position: 1 }),
      image({ stationIdentity: 'bressermooca' }),
    ], catalog);

    expect(plan.changes.map((change) => change.isDefault)).toEqual([true, false]);
  });

  it('is idempotent after the assignments are applied', () => {
    const assignments = { 'station-images/rail/legacy.avif': 'lapalinha8' };
    const first = planLegacyReassignments([image()], catalog, assignments);
    expect(first.changes).toHaveLength(1);
    expect(planLegacyReassignments(first.changes, catalog, assignments)).toEqual({ changes: [], unresolved: [] });
  });

  it('rejects unknown keys and assignments to a different station', () => {
    expect(() => planLegacyReassignments([image()], catalog, { missing: 'lapalinha7' })).toThrow('unknown image');
    expect(() => planLegacyReassignments([image()], catalog, {
      'station-images/rail/legacy.avif': 'aguabrancalinha7',
    })).toThrow('outside');
  });

  it('reports missing catalog targets instead of silently skipping legacy photos', () => {
    expect(planLegacyReassignments([image()], [])).toEqual({
      changes: [],
      unresolved: [{ key: image().key, previousIdentity: 'lapa', candidates: [] }],
    });
  });

  it('validates the reviewed assignment file', () => {
    expect(parseAssignments({ photo: 'lapalinha7' })).toEqual({ photo: 'lapalinha7' });
    expect(() => parseAssignments([])).toThrow();
    expect(() => parseAssignments({ photo: 7 })).toThrow();
  });
});
