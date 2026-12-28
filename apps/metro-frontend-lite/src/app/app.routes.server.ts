import { RenderMode, type ServerRoute } from '@angular/ssr';
import { cityPath, SUPPORTED_CITIES } from '@metro/shared/cities';
import { cityRoutes } from './cities/city-apps';

export const serverRoutes: ServerRoute[] = [
  { path: '', renderMode: RenderMode.Client },
  ...SUPPORTED_CITIES.flatMap((city) =>
    cityRoutes[city.id]
      .filter((route) => route.data?.['clientRender'])
      .map((route): ServerRoute => ({
        path: cityPath(route.path, city.id).slice(1),
        renderMode: RenderMode.Client,
      })),
  ),
  { path: '**', renderMode: RenderMode.Server },
];
