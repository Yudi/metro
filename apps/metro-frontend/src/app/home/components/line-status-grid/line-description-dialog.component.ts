import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import {
  MatDialogModule,
  MatDialogRef,
  MAT_DIALOG_DATA,
} from '@angular/material/dialog';

import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { FavoritesService } from '@metro/shared/api';
import { Router } from '@angular/router';
import {
  getExpressoLinha10DefaultPeriod,
  getExpressoLinha10DepartureTime,
  SpecialRailIssue,
} from '@metro/shared/utils';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { CityContextService } from '@metro/shared/cities/angular';

export interface LineScheduleSection {
  period: 'Manhã' | 'Tarde';
  origin: string;
  destination: string;
  stops: readonly string[];
  times: readonly string[];
}

export interface LineDescriptionDialogData {
  title: string;
  description?: string | null;
  detail?: string | null;
  paese?: boolean;
  issues?: SpecialRailIssue[];
  details?: string[];
  scheduleSections?: readonly LineScheduleSection[];
  isHoliday?: boolean;
  note?: string;
  link?: {
    label: string;
    url: string;
  };
  specialLineCode?: string;
}

@Component({
  selector: 'app-line-description-dialog',
  imports: [
    MatDialogModule,
    MatButtonModule,
    MatIconModule,
    MatButtonToggleModule,
  ],
  template: `
    <h2 mat-dialog-title cdkFocusInitial tabindex="-1">{{ data.title }}</h2>
    <mat-dialog-content class="line-description-content">
      @if (data.description) {
        <p class="lead">{{ data.description }}</p>
      }

      @if (data.detail) {
        <p>{{ data.detail }}</p>
      }

      @if (data.scheduleSections?.length) {
        <mat-button-toggle-group
          aria-label="Período das partidas"
          [value]="period()"
          (change)="period.set($event.value)"
          hideSingleSelectionIndicator
        >
          <mat-button-toggle value="Manhã">Manhã</mat-button-toggle>
          <mat-button-toggle value="Tarde">Tarde</mat-button-toggle>
        </mat-button-toggle-group>

        <div class="schedule-list">
          @for (section of visibleRoutes(); track section.origin + section.destination) {
            <section class="schedule-section">
              <div class="schedule-section-header">
                <h3>{{ section.origin }} → {{ section.destination }}</h3>
                @if (section.stops.length === 1) {
                  <p>Com parada em {{ section.stops[0] }}</p>
                } @else if (section.stops.length > 1) {
                  <p>Com paradas em {{ section.stops.join(' e ') }}</p>
                } @else {
                  <p>Sem paradas intermediárias</p>
                }
              </div>
              <ul [attr.aria-label]="'Partidas de ' + section.origin + ' para ' + section.destination">
                @for (departure of section.departures; track $index) {
                  <li
                    [class.past-departure]="departure.past"
                    [class.next-departure]="departure.next"
                  >
                    @if (departure.next) {
                      <span class="cdk-visually-hidden">Próxima partida: </span>
                    } @else if (departure.past) {
                      <span class="cdk-visually-hidden">Horário passado: </span>
                    }
                    <span class="departure-time">{{ departure.time }}</span>
                  </li>
                }
              </ul>
            </section>
          }
        </div>
      }

      @if (data.note) {
        <p class="note">{{ data.note }}</p>
      }

      @if (data.issues?.length) {
        <section class="issue-section">
          <h3>Alterações</h3>
          <ul>
            @for (issue of data.issues; track issue.code) {
              <li>
                <strong>{{ issue.line }}:</strong>
                {{ issue.description }}
              </li>
            }
          </ul>
        </section>
      }

      @if (data.details?.length) {
        @for (detail of data.details; track detail) {
          <p>{{ detail }}</p>
        }
      }

      @if (data.link) {
        <a
          class="source-link"
          [href]="data.link.url"
          target="_blank"
          rel="noopener noreferrer"
        >
          {{ data.link.label }}
        </a>
      }

      @if (data.paese) {
        <section class="paese-info" aria-label="Informação sobre reembolso">
          <h3>
            <mat-icon aria-hidden="true">info</mat-icon>
            Informação
          </h3>
          <p>
            Em caso de falhas no transporte, o passageiro pode ter o direito de
            solicitar o reembolso da tarifa. Procure o supervisor da estação
            antes de passar pela catraca de saída.
          </p>
        </section>
      }
    </mat-dialog-content>
    <mat-dialog-actions>
      @if (data.specialLineCode) {
        <button
          mat-icon-button
          type="button"
          class="favorite-button"
          [class.favorited]="isFavorite()"
          (click)="toggleFavorite()"
          (mouseenter)="setFavoriteHover(true)"
          (mouseleave)="setFavoriteHover(false)"
          [attr.aria-label]="
            isFavorite() ? 'Remover dos favoritos' : 'Adicionar aos favoritos'
          "
        >
          <mat-icon>{{ favoriteIcon() }}</mat-icon>
        </button>
        <button matButton (click)="viewOnMap()">Ver no mapa</button>
      }
      <button matButton (click)="close()">Fechar</button>
    </mat-dialog-actions>
  `,
  styles: `
    :host {
      color: var(--mat-sys-on-surface);
    }

    h2[mat-dialog-title] {
      padding-bottom: 0;
      line-height: 1.2;
      text-wrap: balance;
    }

    .line-description-content {
      display: flex;
      flex-direction: column;
      gap: 0.9rem;
      min-width: min(560px, calc(100vw - 64px));
      max-width: 680px;
    }

    p {
      margin: 0;
      line-height: 1.5;
      text-wrap: pretty;
    }

    .lead {
      color: var(--mat-sys-on-surface);
    }

    mat-button-toggle-group {
      flex-shrink: 0;
    }

    mat-button-toggle {
      flex: 1;
    }

    .schedule-section {
      display: grid;
      gap: 0.5rem;
    }

    .schedule-section + .schedule-section {
      margin-top: 1rem;
      padding-top: 1rem;
      border-top: 1px solid var(--mat-sys-outline-variant);
    }

    .schedule-section ul {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(3.6rem, 1fr));
      gap: 0.375rem;
      margin: 0;
      padding: 0;
      list-style: none;
      font-variant-numeric: tabular-nums;
    }

    .schedule-section li {
      padding-block: 0.25rem;
      border-radius: 6px;
      text-align: center;
      color: var(--mat-sys-on-primary-container);
      background: var(--mat-sys-primary-container);
    }

    .schedule-section .past-departure {
      background: var(--mat-sys-surface-container);
      color: var(--mat-sys-on-surface-variant);
    }

    .schedule-section .next-departure {
      background: var(--mat-sys-primary);
      color: var(--mat-sys-on-primary);
      font-weight: 700;
    }

    .schedule-section-header {
      display: flex;
      flex-direction: column;
      gap: 0.2rem;
    }

    .schedule-section h3,
    .issue-section h3 {
      margin: 0;
      color: var(--mat-sys-on-surface);
      font-size: 0.95rem;
      font-weight: 700;
      line-height: 1.25;
    }

    .schedule-section p,
    .note,
    .source-link {
      color: var(--mat-sys-on-surface-variant);
      font-size: 0.88rem;
    }

    .paese-info {
      display: flex;
      flex-direction: column;
      gap: 0.35rem;
      padding-top: 0.9rem;
      border-top: 1px solid var(--mat-sys-outline-variant);
    }

    .paese-info h3 {
      display: flex;
      align-items: center;
      gap: 0.4rem;
      margin: 0;
      font-size: 0.9rem;
      font-weight: 700;
    }

    .paese-info mat-icon {
      width: 1.1rem;
      height: 1.1rem;
      font-size: 1.1rem;
    }

    .issue-section {
      display: flex;
      flex-direction: column;
      gap: 0.45rem;
      padding: 0.8rem 0.9rem;
      border-radius: 12px;
      background: var(--mat-sys-error-container);
      color: var(--mat-sys-on-error-container);
    }

    .issue-section h3 {
      color: inherit;
    }

    .issue-section ul {
      display: flex;
      flex-direction: column;
      gap: 0.4rem;
      margin: 0;
      padding-left: 1.1rem;
    }

    .issue-section li {
      line-height: 1.45;
    }

    .source-link {
      width: fit-content;
      color: var(--mat-sys-primary);
      font-weight: 600;
      text-decoration-thickness: 0.08em;
      text-underline-offset: 0.18em;
    }

    .favorite-button {
      color: var(--mat-sys-on-surface-variant);
    }

    .favorite-button:hover,
    .favorite-button.favorited {
      color: #e91e63;
    }

    .favorite-button.favorited:hover {
      color: var(--mat-sys-error);
    }

    @media (max-width: 599px) {
      .line-description-content {
        min-width: 0;
      }
    }
  `,
})
export class LineDescriptionDialogComponent {
  readonly dialogRef = inject(MatDialogRef<LineDescriptionDialogComponent>);
  readonly data = inject<LineDescriptionDialogData>(MAT_DIALOG_DATA);
  readonly period = signal<LineScheduleSection['period']>(
    getExpressoLinha10DefaultPeriod(new Date(), this.data.isHoliday),
  );
  private readonly departureTime = signal(
    getExpressoLinha10DepartureTime(new Date(), this.data.isHoliday),
  );
  readonly visibleRoutes = computed(() => {
    const currentTime = this.departureTime();
    const routes = this.data.scheduleSections?.filter((route) => route.period === this.period());
    return routes?.map((route) => {
      const nextTime = currentTime === null
        ? undefined
        : route.times.find((time) => time >= currentTime);
      return {
        ...route,
        departures: route.times.map((time) => ({
          time,
          past: currentTime !== null && time < currentTime,
          next: time === nextTime,
        })),
      };
    });
  });

  constructor() {
    if (this.data.scheduleSections?.length) {
      const timer = setInterval(() => {
        this.departureTime.set(getExpressoLinha10DepartureTime(new Date(), this.data.isHoliday));
      }, 1000);
      inject(DestroyRef).onDestroy(() => clearInterval(timer));
    }
  }

  private readonly favoritesService = inject(FavoritesService);
  private readonly router = inject(Router);
  private readonly cityContext = inject(CityContextService);
  readonly isFavorite = computed(() =>
    this.data.specialLineCode
      ? this.favoritesService.isFavorite(this.data.specialLineCode, 'railLine')
      : false,
  );
  readonly favoriteHovered = signal(false);
  readonly favoriteIcon = computed(() => {
    if (this.isFavorite()) {
      return this.favoriteHovered() ? 'favorite_border' : 'favorite';
    }

    return this.favoriteHovered() ? 'favorite' : 'favorite_border';
  });

  close(): void {
    this.dialogRef.close();
  }

  toggleFavorite(): void {
    const code = this.data.specialLineCode;
    if (!code) {
      return;
    }

    if (this.isFavorite()) {
      this.favoritesService.removeFavorite(code, 'railLine');
    } else {
      this.favoritesService.addFavorite(code, 'railLine');
    }
  }

  setFavoriteHover(hovered: boolean): void {
    this.favoriteHovered.set(hovered);
  }

  viewOnMap(): void {
    const code = this.data.specialLineCode;
    if (!code) {
      return;
    }

    this.dialogRef.close();
    void this.router.navigate([this.cityContext.path('/mapa')], {
      queryParams: { railLine: code },
    });
  }
}
