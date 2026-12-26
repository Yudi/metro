import { DOCUMENT } from '@angular/common';
import { Service, inject } from '@angular/core';
import ImageLayer from 'ol/layer/Image';
import type { Extent } from 'ol/extent';
import { fromLonLat } from 'ol/proj';
import ImageCanvasSource from 'ol/source/ImageCanvas';
import type { Size } from 'ol/size';
import { MapService } from '../components/map/map.service';
import type {
  RoutingItinerary,
  RoutingLeg,
} from '@metro/shared/routing-contracts';
import { decodeRoutingGeometry, getItineraryCoordinates } from './routing.utils';

interface DrawPath {
  mode: RoutingLeg['mode'];
  color: string;
  coordinates: number[][];
}

interface DrawMarker {
  coordinate: number[];
  label: 'A' | 'B';
}

interface CanvasPalette {
  primary: string;
  surface: string;
  onPrimary: string;
  onSurfaceVariant: string;
}

const FALLBACK_PALETTE: CanvasPalette = {
  primary: '#1769aa',
  surface: '#ffffff',
  onPrimary: '#ffffff',
  onSurfaceVariant: '#59616b',
};

/** Renders the active itinerary outside the selectable stop/route layers. */
@Service()
export class JourneyRouteLayerService {
  private readonly document = inject(DOCUMENT);
  private readonly map = inject(MapService);
  private layer: ImageLayer<ImageCanvasSource> | null = null;
  private source: ImageCanvasSource | null = null;
  private paths: DrawPath[] = [];
  private markers: DrawMarker[] = [];
  private palette = FALLBACK_PALETTE;

  /** The layer is created only after MapComponent's afterNextRender callback. */
  getLayer(): ImageLayer<ImageCanvasSource> {
    if (this.layer) return this.layer;

    this.source = new ImageCanvasSource({
      ratio: 1,
      canvasFunction: (extent, resolution, pixelRatio, size) =>
        this.renderCanvas(extent, resolution, pixelRatio, size),
    });
    this.layer = new ImageLayer({ source: this.source, zIndex: 60 });
    return this.layer;
  }

  showItinerary(itinerary: RoutingItinerary): void {
    this.palette = this.readPalette();
    this.paths = itinerary.legs.flatMap((leg) => {
      const coordinates = decodeRoutingGeometry(leg.geometry);
      if (coordinates.length < 2) return [];
      return [{
        mode: leg.mode,
        color: this.legColor(leg),
        coordinates: coordinates.map((coordinate) => fromLonLat(coordinate)),
      }];
    });

    const first = itinerary.legs[0];
    const last = itinerary.legs[itinerary.legs.length - 1];
    this.markers = [];
    if (first) {
      this.markers.push({
        coordinate: fromLonLat([first.from.longitude, first.from.latitude]),
        label: 'A',
      });
    }
    if (last) {
      this.markers.push({
        coordinate: fromLonLat([last.to.longitude, last.to.latitude]),
        label: 'B',
      });
    }

    this.source?.changed();
    this.map.fitToCoordinates(getItineraryCoordinates(itinerary));
  }

  clear(): void {
    this.paths = [];
    this.markers = [];
    this.source?.changed();
  }

  private legColor(leg: RoutingLeg): string {
    if (leg.mode === 'WALK') {
      return this.palette.onSurfaceVariant;
    }
    const value = leg.routeColor?.trim() ?? '';
    return /^#?[0-9a-f]{6}$/i.test(value)
      ? value.startsWith('#') ? value : `#${value}`
      : this.palette.primary;
  }

  private renderCanvas(
    extent: Extent,
    resolution: number,
    pixelRatio: number,
    size: Size,
  ): HTMLCanvasElement {
    const canvas = this.document.createElement('canvas');
    // ImageCanvasSource passes a pixelRatio-scaled canvas size already.
    const width = Math.max(1, Math.ceil(size[0]));
    const height = Math.max(1, Math.ceil(size[1]));
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context || !Number.isFinite(resolution) || resolution <= 0) {
      return canvas;
    }

    context.scale(pixelRatio, pixelRatio);
    context.lineCap = 'round';
    context.lineJoin = 'round';

    for (const path of this.paths) {
      const pixels = path.coordinates.map((coordinate) =>
        this.toCanvasPixel(coordinate, extent, resolution),
      );
      if (pixels.length < 2) continue;
      this.strokePath(context, pixels, path.mode === 'WALK', path.color);
    }

    for (const marker of this.markers) {
      this.drawMarker(
        context,
        this.toCanvasPixel(marker.coordinate, extent, resolution),
        marker.label,
      );
    }

    return canvas;
  }

  private strokePath(
    context: CanvasRenderingContext2D,
    coordinates: readonly (readonly [number, number])[],
    walking: boolean,
    color: string,
  ): void {
    context.beginPath();
    coordinates.forEach(([x, y], index) => {
      if (index === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    });

    const dash = walking ? [7, 6] : [];
    context.setLineDash(dash);
    context.strokeStyle = this.palette.surface;
    context.lineWidth = 10;
    context.stroke();
    context.strokeStyle = color;
    context.lineWidth = 6;
    context.stroke();
    context.setLineDash([]);
  }

  private drawMarker(
    context: CanvasRenderingContext2D,
    [x, y]: readonly [number, number],
    label: string,
  ): void {
    context.beginPath();
    context.arc(x, y, 10, 0, Math.PI * 2);
    context.fillStyle = this.palette.primary;
    context.fill();
    context.lineWidth = 3;
    context.strokeStyle = this.palette.surface;
    context.stroke();
    context.fillStyle = this.palette.onPrimary;
    context.font = '600 10px Inter, sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(label, x, y + 0.5);
  }

  private toCanvasPixel(
    coordinate: readonly number[],
    extent: Extent,
    resolution: number,
  ): [number, number] {
    return [
      (coordinate[0] - extent[0]) / resolution,
      (extent[3] - coordinate[1]) / resolution,
    ];
  }

  private readPalette(): CanvasPalette {
    const probe = this.document.createElement('span');
    probe.setAttribute('aria-hidden', 'true');
    Object.assign(probe.style, {
      position: 'absolute',
      visibility: 'hidden',
      pointerEvents: 'none',
      width: '0',
      height: '0',
    });
    const host = this.document.querySelector('.map-wrapper') ??
      this.document.body ?? this.document.documentElement;
    host.appendChild(probe);

    const resolve = (token: keyof CanvasPalette, fallback: string): string => {
      probe.dataset['routingCanvasColor'] = token;
      probe.style.color = `var(--mat-sys-${token.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}, ${fallback})`;
      return this.document.defaultView?.getComputedStyle(probe).color.trim() || fallback;
    };

    const palette = {
      primary: resolve('primary', FALLBACK_PALETTE.primary),
      surface: resolve('surface', FALLBACK_PALETTE.surface),
      onPrimary: resolve('onPrimary', FALLBACK_PALETTE.onPrimary),
      onSurfaceVariant: resolve(
        'onSurfaceVariant',
        FALLBACK_PALETTE.onSurfaceVariant,
      ),
    };
    probe.remove();
    return palette;
  }
}
