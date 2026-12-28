import type { TransitCity, TransitServiceArea } from './city';

export function normalizePlaceName(value?: string | null): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Keep all addresses, with stable ordering inside each geographic tier. */
export function createAddressPriority(city: TransitCity) {
  const center = normalizePlaceName(city.name);
  const stateNames = new Set([city.state.name, city.state.code].map(normalizePlaceName));
  const preferred = new Set([
    ...city.serviceArea.municipalities,
    ...(city.searchPriorityCities ?? []),
  ].map(normalizePlaceName));

  return (municipality?: string, state?: string): number => {
    const stateName = normalizePlaceName(state);
    if (stateName && !stateNames.has(stateName)) return 3;
    const name = normalizePlaceName(municipality);
    if (name === center) return 0;
    if (preferred.has(name)) return 1;
    return stateName ? 2 : 3;
  };
}

export function otherServiceAreaName(
  city: TransitCity,
  area?: TransitServiceArea | null,
): string | undefined {
  return area && area.id !== city.serviceArea.id ? area.name : undefined;
}
