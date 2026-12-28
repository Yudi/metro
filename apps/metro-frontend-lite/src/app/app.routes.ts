import type { Routes } from '@angular/router';
import { DEFAULT_CITY, SUPPORTED_CITIES } from '@metro/shared/cities';
import { SeoGuard } from '@metro/shared/seo';
import { cityRoutes } from './cities/city-apps';

export const routes: Routes = [
  {
    path: '',
    canActivateChild: [SeoGuard],
    loadComponent: () =>
      import('./shared/layout/main-layout/main-layout').then(
        (m) => m.MainLayout,
      ),
    children: [
      { path: '', pathMatch: 'full', redirectTo: DEFAULT_CITY.id },
      ...SUPPORTED_CITIES.map((city) => ({
        path: city.id,
        data: { cityId: city.id },
        children: cityRoutes[city.id],
      })),
    ],
  },
];
