import { CityContextService } from '@metro/shared/cities/angular';
import { cityApps } from '../cities/city-apps';
import { Component, computed, inject } from '@angular/core';
import { LicenseComponent } from './license/license.component';

@Component({
  selector: 'app-about',
  imports: [LicenseComponent],
  templateUrl: './about.component.html',
  styleUrl: './about.component.scss',
})
export class AboutComponent {
  readonly cityContext = inject(CityContextService);
  readonly sources = computed(() => cityApps[this.cityContext.id()].presentation.dataSources);
}
