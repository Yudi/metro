import { getRailStationImageIdentityKey } from './station-image-identity.utils';

describe('getRailStationImageIdentityKey', () => {
  it('keeps original keys and separates same-named places in other catalogs', () => {
    expect(getRailStationImageIdentityKey('Central', 1, 'sp')).toBe('central');
    expect(getRailStationImageIdentityKey('Central', 1, 'another-city')).toBe('another-city_central');
    expect(getRailStationImageIdentityKey('Central', 1, 'another-city'))
      .not.toBe(getRailStationImageIdentityKey('Central', 1, 'third-city'));
  });

  it.each(['Lapa', 'Água Branca', 'Mooca'])(
    'keeps %s separate by line and requires an unambiguous identity',
    (name) => {
      const first = getRailStationImageIdentityKey(name, 7);
      expect(first).toBeDefined();
      expect(first).not.toBe(getRailStationImageIdentityKey(name, 8));
      expect(first).toBe(getRailStationImageIdentityKey(`${name} (linha 7)`));
      expect(first).toBe(getRailStationImageIdentityKey(name, 'L7'));
      expect(getRailStationImageIdentityKey(name)).toBeUndefined();
    },
  );

  it('uses the physical station qualifier before the selected line', () => {
    expect(getRailStationImageIdentityKey('Lapa (linha 8)', 7)).toBe('lapalinha8');
  });

  it('keeps real interchanges and existing punctuation identities shared', () => {
    expect(getRailStationImageIdentityKey('Luz (linha 1)', 1)).toBe('luz');
    expect(getRailStationImageIdentityKey('Luz', 4)).toBe('luz');
    expect(getRailStationImageIdentityKey('Engº. Goulart')).toBe('engº.goulart');
  });
});
