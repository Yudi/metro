import {
  normalizePlaceName,
  type MunicipalServiceArea,
  type TransitServiceArea,
} from '@metro/shared/cities';

/** Only attach an area when the whole group agrees. Never infer it from an operator. */
export function commonServiceArea(
  areas: readonly (TransitServiceArea | undefined)[],
): TransitServiceArea | undefined {
  const first = areas[0];
  return first && areas.every((area) => area?.id === first.id) ? first : undefined;
}

export class ServiceAreaCatalog {
  private readonly byId = new Map<string, TransitServiceArea>();
  private readonly byMunicipality = new Map<string, TransitServiceArea>();

  constructor(
    private readonly stateCode: string,
    areas: readonly MunicipalServiceArea[],
  ) {
    for (const { id, name, municipalities } of areas) {
      if (this.byId.has(id)) throw new Error('Duplicate service area ' + id);
      const area = { id, name };
      this.byId.set(id, area);
      for (const municipality of municipalities) {
        const key = normalizePlaceName(municipality);
        if (this.byMunicipality.has(key)) {
          throw new Error('Ambiguous municipality ' + municipality);
        }
        this.byMunicipality.set(key, area);
      }
    }
  }

  find(id: string): TransitServiceArea | undefined {
    return this.byId.get(id);
  }

  /** Match whole municipality names, never streets, districts or terminal names. */
  forRoute(longName?: string): TransitServiceArea | undefined {
    if (!longName) return undefined;
    const endpoints = longName.replace(/\([^()]*\)/g, '').trim().split(/\s+[-–—]\s+/);
    if (endpoints.length !== 2) return undefined;
    return commonServiceArea(
      endpoints.map((name) => this.byMunicipality.get(normalizePlaceName(name))),
    );
  }

  /** Addresses can carry two municipalities near a boundary. Do not pick one arbitrarily. */
  forAddress(
    address?: string | null,
    description?: string | null,
    indexedAreaId?: string,
  ): TransitServiceArea | undefined {
    const evidence = indexedAreaId ? [this.find(indexedAreaId)] : [];
    for (const text of [address, description]) {
      if (!text) continue;
      for (const part of text.split(',')) {
        const match = /^(.+?)\s+[-–]\s+([a-z]{2})\s*$/i.exec(part);
        if (!match) continue;
        const area = this.byMunicipality.get(normalizePlaceName(match[1]));
        if (area) evidence.push(match[2].toUpperCase() === this.stateCode ? area : undefined);
      }
    }
    return commonServiceArea(evidence);
  }
}
