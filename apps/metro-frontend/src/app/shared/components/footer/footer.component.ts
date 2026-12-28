import { CityContextService } from '@metro/shared/cities/angular';
import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { MatToolbarModule } from '@angular/material/toolbar';
import { cityApps, hasCityPage } from '../../../cities/city-apps';
import { RouterLink } from '@angular/router';

@Component({
  selector: 'app-footer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatToolbarModule, RouterLink],
  templateUrl: './footer.component.html',
  styleUrl: './footer.component.scss',
})
export class FooterComponent {
  readonly cityContext = inject(CityContextService);
  readonly footerLinks = computed(() => {
    const city = this.cityContext.city();
    return [
      ...(hasCityPage(city, 'sobre') ? [{ name: 'Sobre', link: '/sobre', external: false }] : []),
      ...cityApps[city.id].presentation.links.map(({ label, url }) => ({
        name: label, link: url, external: true,
      })),
      { name: 'Política de privacidade', link: 'https://yudi.com.br/privacy-policy', external: true },
    ];
  });
}
