import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'app-history-date-range-fields',
  imports: [FormsModule, MatFormFieldModule, MatInputModule],
  template: `
    <mat-form-field appearance="outline" subscriptSizing="dynamic">
      <mat-label>Início</mat-label>
      <input
        matInput
        type="date"
        [ngModel]="startDate()"
        (ngModelChange)="startDateChange.emit($event)"
      />
    </mat-form-field>

    <mat-form-field appearance="outline" subscriptSizing="dynamic">
      <mat-label>Fim</mat-label>
      <input
        matInput
        type="date"
        [ngModel]="endDate()"
        (ngModelChange)="endDateChange.emit($event)"
      />
    </mat-form-field>
  `,
  styles: [
    `
      :host {
        display: contents;
      }
    `,
  ],
})
export class HistoryDateRangeFieldsComponent {
  readonly startDate = input.required<string>();
  readonly endDate = input.required<string>();
  readonly startDateChange = output<string>();
  readonly endDateChange = output<string>();
}
