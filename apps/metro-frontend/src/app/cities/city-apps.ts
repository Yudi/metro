import type { Route, Routes } from '@angular/router';
import { SAO_PAULO_CITY, type SupportedCity, type SupportedCityId } from '@metro/shared/cities';
import type { MenuDestination } from '../menu/menu-destinations';
import { homeRoute, spFeatureRoutes } from './sp/sp.routes';
import { spPresentation } from './sp/sp.presentation';

export interface CityPresentation {
  readonly mapShortcuts: MenuDestination[];
  readonly links: { label: string; url: string; icon: string }[];
  readonly dataSources: { subject: string; attribution: string }[];
  readonly searchExample: string;
}

interface CityApp {
  home: Route;
  routes: Routes;
  presentation: CityPresentation;
}

export const cityApps: Record<SupportedCityId, CityApp> = {
  [SAO_PAULO_CITY.id]: {
    home: homeRoute,
    routes: spFeatureRoutes,
    presentation: spPresentation,
  },
};

export function hasCityPage(city: SupportedCity, path: string): boolean {
  const relative = path.replace(/^\//, '');
  return cityApps[city.id].routes.some((route) => route.path === relative);
}
