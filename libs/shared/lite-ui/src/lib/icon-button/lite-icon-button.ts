import {
  Component,
  ChangeDetectionStrategy,
  input,
} from '@angular/core';

@Component({
  selector: 'lite-icon-button',
  template: `
    <button
      type="button"
      class="lite-icon-button lite-icon-button--{{ variant() }} lite-icon-button--{{ size() }}"
      [disabled]="disabled()"
      [attr.aria-label]="ariaLabel()"
    >
      <ng-content></ng-content>
    </button>
  `,
  styleUrl: './lite-icon-button.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LiteIconButton {
  readonly variant = input<'default' | 'primary' | 'ghost'>('default');
  readonly size = input<'sm' | 'md' | 'lg'>('md');
  readonly disabled = input(false);
  readonly ariaLabel = input<string>('');
}
