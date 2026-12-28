import { RenderMode, type ServerRoute } from '@angular/ssr';
import { cityPath, SUPPORTED_CITIES } from '@metro/shared/cities';
import { cityApps } from './cities/city-apps';

export const serverRoutes: ServerRoute[] = [
  { path: '', renderMode: RenderMode.Server },
  ...SUPPORTED_CITIES.flatMap((city) =>
    cityApps[city.id].routes
      .filter((route) => route.data?.['serverRender'])
      .map((route): ServerRoute => ({
        path: cityPath(route.path, city.id).slice(1),
        renderMode: RenderMode.Server,
      })),
  ),
  { path: '**', renderMode: RenderMode.Client },
];
