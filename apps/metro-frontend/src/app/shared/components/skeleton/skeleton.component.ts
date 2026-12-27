import { ChangeDetectionStrategy, Component, input } from '@angular/core';

@Component({
  selector: 'app-skeleton',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'status' },
  template: `
    <span class="skeleton-label">{{ label() }}</span>
    <div aria-hidden="true" inert><ng-content /></div>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
  `,
})
export class SkeletonComponent {
  readonly label = input.required<string>();
}
