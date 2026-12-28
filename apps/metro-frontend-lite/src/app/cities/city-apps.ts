import type { Routes } from '@angular/router';
import { SAO_PAULO_CITY, type SupportedCityId } from '@metro/shared/cities';
import { routes as spRoutes } from './sp/sp.routes';

export const cityRoutes: Record<SupportedCityId, Routes> = {
  [SAO_PAULO_CITY.id]: spRoutes,
};
