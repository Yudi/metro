import { CityContextService } from '@metro/shared/cities/angular';
import { createAddressPriority } from '@metro/shared/cities';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Service, inject } from '@angular/core';
import { Observable, map } from 'rxjs';

export type AddressLocationType =
  | 'house'
  | 'street'
  | 'locality'
  | 'district'
  | 'city'
  | 'county'
  | 'state'
  | 'country'
  | 'other';

interface PhotonFeatureCollection {
  type: 'FeatureCollection';
  features: PhotonFeature[];
}

interface PhotonFeature {
  type: 'Feature';
  properties: PhotonProperties;
  geometry: {
    type: 'Point';
    coordinates: [number, number];
  };
}

interface PhotonProperties {
  osm_type?: string;
  osm_id?: number;
  type?: string;
  name?: string;
  street?: string;
  housenumber?: string;
  locality?: string;
  district?: string;
  city?: string;
  county?: string;
  state?: string;
  country?: string;
  postcode?: string;
}

export interface AddressSearchResult {
  id: string;
  label: string;
  description: string;
  type: AddressLocationType;
  latitude: number;
  longitude: number;
  city?: string;
  state?: string;
}

interface RankedAddressSearchResult extends AddressSearchResult {
  priority: number;
  index: number;
}

@Service()
export class AddressSearchService {
  readonly cityContext = inject(CityContextService);
  private readonly http = inject(HttpClient);
  private readonly photonUrl = 'https://photon.komoot.io/api/';

  search(
    query: string,
    prioritizeLat: number = this.cityContext.city().map.center.latitude,
    prioritizeLon: number = this.cityContext.city().map.center.longitude,
  ): Observable<AddressSearchResult[]> {
    const priority = createAddressPriority(this.cityContext.city());
    const params = new HttpParams()
      .set('q', query)
      .set('lat', String(prioritizeLat))
      .set('lon', String(prioritizeLon));

    return this.http
      .get<PhotonFeatureCollection>(this.photonUrl, { params })
      .pipe(
        map((response) =>
          response.features
            .map((feature, index) => this.toResult(feature, index, priority))
            .sort((a, b) => a.priority - b.priority || a.index - b.index)
            .map((result) => ({
              id: result.id,
              label: result.label,
              description: result.description,
              type: result.type,
              latitude: result.latitude,
              longitude: result.longitude,
              city: result.city,
              state: result.state,
            })),
        ),
      );
  }

  private toResult(
    feature: PhotonFeature,
    index: number,
    priority: ReturnType<typeof createAddressPriority>,
  ): RankedAddressSearchResult {
    const properties = feature.properties;
    const [longitude, latitude] = feature.geometry.coordinates;
    const type = this.toLocationType(properties.type);
    const label = this.getName(properties);
    const city = properties.city ?? properties.county;
    const state = properties.state;

    return {
      id: `${properties.osm_type ?? 'photon'}-${properties.osm_id ?? index}`,
      label,
      description: this.getDescription(properties),
      type,
      latitude,
      longitude,
      city,
      state,
      priority: priority(city, state),
      index,
    };
  }

  private getName(properties: PhotonProperties): string {
    if (properties.name) {
      return properties.name;
    }

    const streetAddress = [properties.street, properties.housenumber]
      .filter(Boolean)
      .join(', ');

    return streetAddress || properties.city || properties.state || 'Local';
  }

  private getDescription(properties: PhotonProperties): string {
    return [
      properties.district ?? properties.locality,
      properties.city ?? properties.county,
      properties.state,
      properties.postcode,
    ]
      .filter(Boolean)
      .join(', ');
  }

  private toLocationType(type: string | undefined): AddressLocationType {
    switch (type) {
      case 'house':
      case 'street':
      case 'locality':
      case 'district':
      case 'city':
      case 'county':
      case 'state':
      case 'country':
        return type;
      default:
        return 'other';
    }
  }
}
