import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { SkeletonComponent } from './skeleton.component';

@Component({
  selector: 'app-transit-list-skeleton',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SkeletonComponent],
  template: `
    <app-skeleton [label]="label()">
      @for (width of [74, 58, 84]; track width) {
        <div class="row" [class]="layout()">
          @if (layout() === 'route') {
            <span class="skeleton-bar skeleton-badge"></span>
          } @else {
            <span class="skeleton-bar skeleton-icon"></span>
          }
          <div class="skeleton-copy">
            <span class="skeleton-bar skeleton-title" [style.width.%]="width"></span>
            <span class="skeleton-bar skeleton-caption"></span>
          </div>
        </div>
      }
    </app-skeleton>
  `,
  styles: `
    .row {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 12px 16px;
    }

    .result {
      border: 1px solid var(--mat-sys-outline-variant);
      border-radius: 12px;
      margin-bottom: 8px;
    }

    .result .skeleton-icon {
      width: 40px;
      height: 40px;
      border-radius: 10px;
    }

    .route {
      padding: 8px 6px;
    }
  `,
})
export class TransitListSkeletonComponent {
  readonly label = input.required<string>();
  readonly layout = input.required<'result' | 'address' | 'route'>();
}
