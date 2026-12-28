import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { CityContextService } from '@metro/shared/cities/angular';
import { cityRoutes } from '../cities/city-apps';

@Component({
  selector: 'app-home',
  imports: [RouterLink],
  templateUrl: './home.html',
  styleUrl: './home.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Home {
  readonly cityContext = inject(CityContextService);
  readonly links = computed(() =>
    cityRoutes[this.cityContext.id()]
      .filter((route) => route.data?.['menuLabel'])
      .sort((a, b) => a.data?.['menuOrder'] - b.data?.['menuOrder'])
      .map((route) => ({
        label: route.data?.['menuLabel'],
        route: this.cityContext.path(route.path),
      })),
  );
}
