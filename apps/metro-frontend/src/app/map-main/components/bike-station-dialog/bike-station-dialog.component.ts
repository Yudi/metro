import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import {
  MAT_DIALOG_DATA,
  MatDialogModule,
  MatDialogRef,
} from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { FavoritesService } from '@metro/shared/api';
import { BikeStation, BikeVehicleAvailability } from '../map/map.types';
import {
  closeMapPanelOrDialog,
  MAP_PANEL_REF,
} from '../map/map-panel/map-panel-ref';

export interface BikeStationDialogData {
  station: BikeStation;
}

export interface BikeStationDialogResult {
  action: 'select';
  stationId: string;
}

@Component({
  selector: 'app-bike-station-dialog',
  imports: [
    DatePipe,
    MatDialogModule,
    MatButtonModule,
    MatIconModule,
  ],
  templateUrl: './bike-station-dialog.component.html',
  styleUrls: ['./bike-station-dialog.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.embedded]': 'embedded()' },
})
export class BikeStationDialogComponent {
  readonly embedded = input(false);
  readonly stationOverride = input<BikeStation | null>(null);
  protected readonly panelRef = inject(MAP_PANEL_REF, { optional: true });
  private readonly dialogRef = inject(
    MatDialogRef<BikeStationDialogComponent, BikeStationDialogResult>,
    { optional: true },
  );
  private readonly dialogData = inject<BikeStationDialogData>(MAT_DIALOG_DATA);

  private readonly favoritesService = inject(FavoritesService);

  private readonly stationSignal = signal(this.dialogData.station);
  readonly station = computed(
    () => this.stationOverride() ?? this.stationSignal(),
  );

  readonly favoriteId = computed(() => this.station().stationId);

  readonly isFavorite = computed(() =>
    this.favoritesService.isFavorite(this.favoriteId(), 'bikeStation'),
  );

  readonly hovered = signal(false);

  readonly favoriteIcon = computed(() => {
    const fav = this.isFavorite();
    const hover = this.hovered();

    if (fav) {
      return hover ? 'favorite_border' : 'favorite';
    }
    return hover ? 'favorite' : 'favorite_border';
  });

  readonly availableVehicles = computed(() =>
    this.station().vehicleAvailability.filter((vehicle) => vehicle.count > 0),
  );

  readonly detailsLoaded = computed(() => this.station().detailsLoaded);
  readonly detailsError = computed(() => this.station().detailsError ?? false);
  // Map summaries contain bike counts, but no return availability or operation flags.
  readonly availabilityUnknown = computed(() => !this.detailsLoaded());
  readonly pickupSuspended = computed(() =>
    this.detailsLoaded() && (!this.station().isInstalled || !this.station().isRenting),
  );
  readonly returnSuspended = computed(() =>
    this.detailsLoaded() && (!this.station().isInstalled || !this.station().isReturning),
  );
  readonly expandedVehicleTypes = signal<ReadonlySet<string>>(new Set());

  togglePricing(vehicleTypeId: string): void {
    this.expandedVehicleTypes.update((expanded) => {
      const next = new Set(expanded);
      if (next.has(vehicleTypeId)) {
        next.delete(vehicleTypeId);
      } else {
        next.add(vehicleTypeId);
      }
      return next;
    });
  }

  updateStation(station: BikeStation): void {
    this.stationSignal.set(station);
  }
  isElectric(vehicle: BikeVehicleAvailability): boolean {
    return vehicle.propulsionType === 'electric_assist';
  }

  close(): void {
    closeMapPanelOrDialog(this.panelRef, this.dialogRef);
  }

  toggleFavorite(): void {
    const id = this.favoriteId();
    if (this.isFavorite()) {
      this.favoritesService.removeFavorite(id, 'bikeStation');
    } else {
      this.favoritesService.addFavorite(id, 'bikeStation');
    }
  }

  setFavoriteHover(isHovering: boolean): void {
    this.hovered.set(isHovering);
  }

  vehicleTypeLabel(vehicle: BikeVehicleAvailability): string {
    if (this.isElectric(vehicle)) return 'Elétrica';
    if (vehicle.propulsionType === 'human') return 'Convencional';
    return 'Bicicleta';
  }

  selectStation(): void {
    closeMapPanelOrDialog(this.panelRef, this.dialogRef, {
      action: 'select',
      stationId: this.station().stationId,
    });
  }
}
