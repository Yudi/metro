/** A geographic label is independent of whether the app has a route for it. */
export interface TransitServiceArea {
  readonly id: string;
  readonly name: string;
}

export interface MunicipalServiceArea extends TransitServiceArea {
  readonly municipalities: readonly string[];
}

/** Public network capabilities. A vehicle position does not imply an arrival prediction. */
export interface TransitBusAgency {
  readonly id: string;
  readonly name: string;
  readonly aliases?: readonly string[];
  readonly unqualifiedIds?: boolean;
  readonly predictions?: boolean;
  readonly vehicleKey?: 'routeId' | 'shortName';
  readonly scheduledDepartures?: boolean;
  readonly sundayFree?: boolean;
  readonly noticeCode?: RegExp;
  readonly publishedItineraryCode?: RegExp;
}

export interface TransitCity {
  readonly id: string;
  readonly name: string;
  readonly state: { readonly code: string; readonly name: string };
  readonly serviceArea: MunicipalServiceArea;
  /** In display order. A rail-only city can omit this list. */
  readonly busAgencies?: readonly TransitBusAgency[];
  readonly timeZone: string;
  readonly locale: string;
  readonly siteTitle: string;
  readonly description: string;
  readonly map: {
    readonly center: { readonly latitude: number; readonly longitude: number };
    readonly zoom: number;
  };
  /** Additional destinations to prioritize without changing area membership. */
  readonly searchPriorityCities?: readonly string[];
}
