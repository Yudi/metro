import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { SkeletonComponent } from '../components/skeleton/skeleton.component';

@Component({
  selector: 'app-history-skeleton',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SkeletonComponent],
  styleUrl: './history-skeleton.component.scss',
  template: `
    <app-skeleton [label]="label()">
      <div class="table-shell">
        <table>
          <thead>
            <tr>
              @for (column of columns(); track column) {
                <th>{{ column }}</th>
              }
            </tr>
          </thead>
          <tbody>
            @for (width of [82, 68, 74, 90, 70]; track width) {
              <tr>
                @for (column of columns(); track column) {
                  <td><span class="skeleton-bar" [style.width.%]="width"></span></td>
                }
              </tr>
            }
          </tbody>
        </table>
      </div>
    </app-skeleton>
  `,
})
export class HistorySkeletonComponent {
  readonly label = input.required<string>();
  readonly columns = input.required<readonly string[]>();
}
