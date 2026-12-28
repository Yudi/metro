import { DEFAULT_CITY, getCity } from './city-registry';
import { createAddressPriority, otherServiceAreaName } from './service-area';

describe('service areas and address priority', () => {
  it('keeps the metropolitan area distinct from additional address preferences', () => {
    const { municipalities } = DEFAULT_CITY.serviceArea;
    expect(new Set(municipalities).size).toBe(39);
    expect(municipalities).toContain('Guararema');
    expect(municipalities).not.toContain('Jundiaí');
    const rank = createAddressPriority(DEFAULT_CITY);
    expect(rank('SAO PAULO', 'SP')).toBe(0);
    expect(rank('  Poa ', 'São Paulo')).toBe(1);
    expect(rank('Embu Guacu')).toBe(1);
    expect(rank('Jundiai')).toBe(1);
    expect(rank('Santos', 'São Paulo')).toBe(2);
    expect(rank('Santo André', 'PB')).toBe(3);
    expect(rank()).toBe(3);
  });

  it('uses the selected state, municipality and region even when their names differ', () => {
    const city = {
      ...DEFAULT_CITY,
      id: 'recife',
      name: 'Recife',
      state: { name: 'Pernambuco', code: 'PE' },
      serviceArea: { id: 'recife', name: 'Grande Recife', municipalities: ['Recife', 'Olinda'] },
      searchPriorityCities: [],
    };
    const rank = createAddressPriority(city);
    expect(rank('Recife', 'PE')).toBe(0);
    expect(rank('Olinda', 'pernambuco')).toBe(1);
    expect(rank('Caruaru', 'pe')).toBe(2);
    expect(rank('São Paulo', 'SP')).toBe(3);
    expect(otherServiceAreaName(city, DEFAULT_CITY.serviceArea)).toBe('Grande São Paulo');
    expect(otherServiceAreaName(city, city.serviceArea)).toBeUndefined();
    expect(otherServiceAreaName(city, null)).toBeUndefined();
    expect(getCity(city.serviceArea.id)).toBeUndefined();
  });
});
