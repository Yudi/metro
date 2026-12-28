import type { Routes } from '@angular/router';
import { DEFAULT_CITY, SUPPORTED_CITIES } from '@metro/shared/cities';
import { cityApps } from './cities/city-apps';
import { CityNotFoundComponent } from './cities/city-not-found.component';
import { createCityRoute } from './cities/city.routes';

export const routes: Routes = [
  createCityRoute(DEFAULT_CITY, [cityApps[DEFAULT_CITY.id].home], ''),
  ...SUPPORTED_CITIES.map((city) => createCityRoute(city, cityApps[city.id].routes)),
  { path: '**', component: CityNotFoundComponent },
];
