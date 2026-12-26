import { TestBed } from '@angular/core/testing';
import { MapService } from '../components/map/map.service';
import { JourneyRouteLayerService } from './journey-route-layer.service';
import type { RoutingItinerary } from '@metro/shared/routing-contracts';

describe('JourneyRouteLayerService', () => {
  let service: JourneyRouteLayerService;
  let fitToCoordinates: jest.Mock;

  beforeEach(() => {
    fitToCoordinates = jest.fn();
    TestBed.configureTestingModule({
      providers: [
        JourneyRouteLayerService,
        { provide: MapService, useValue: { fitToCoordinates } },
      ],
    });
    service = TestBed.inject(JourneyRouteLayerService);
  });

  it('uses OpenLayers pixel-ratio dimensions once and does not draw a connector without geometry', () => {
    const scale = jest.fn();
    const moveTo = jest.fn();
    const lineTo = jest.fn();
    const canvasContext = {
      scale,
      beginPath: jest.fn(),
      arc: jest.fn(),
      fill: jest.fn(),
      stroke: jest.fn(),
      fillText: jest.fn(),
      moveTo,
      lineTo,
      setLineDash: jest.fn(),
    };
    const getContext = jest
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(canvasContext as never);
    const itinerary: RoutingItinerary = {
      id: 'no-shape',
      startTime: '2026-10-16T12:00:00-03:00',
      endTime: '2026-10-16T12:30:00-03:00',
      duration: 1_800,
      transfers: 0,
      walkingDuration: 0,
      walkingDistance: 0,
      legs: [{
        id: 'missing-geometry',
        mode: 'RAIL',
        from: { latitude: -23.55, longitude: -46.63, label: 'Origem' },
        to: { latitude: -23.56, longitude: -46.7, label: 'Destino' },
        startTime: '2026-10-16T12:00:00-03:00',
        endTime: '2026-10-16T12:30:00-03:00',
        scheduledStartTime: '2026-10-16T12:00:00-03:00',
        scheduledEndTime: '2026-10-16T12:30:00-03:00',
        duration: 1_800,
        realTime: false,
        estimatedTimetable: false,
        intermediateStops: [],
        steps: [],
      }],
    };

    service.getLayer();
    service.showItinerary(itinerary);
    const source = service.getLayer().getSource() as unknown as {
      get(key: string): unknown;
    };
    const canvasFunction = source.get('canvasFunction') as (
      extent: [number, number, number, number],
      resolution: number,
      pixelRatio: number,
      size: [number, number],
      projection: unknown,
    ) => HTMLCanvasElement;
    const canvas = canvasFunction(
      [0, 0, 200, 100],
      1,
      2,
      [400, 200],
      null,
    );

    expect(canvas.width).toBe(400);
    expect(canvas.height).toBe(200);
    expect(scale).toHaveBeenCalledWith(2, 2);
    expect(moveTo).not.toHaveBeenCalled();
    expect(lineTo).not.toHaveBeenCalled();
    expect(fitToCoordinates).toHaveBeenCalledWith([
      [-46.63, -23.55],
      [-46.7, -23.56],
    ]);
    getContext.mockRestore();
  });

  it('resolves light and dark Material colors before drawing route casings and A/B labels', () => {
    const fillStyles: string[] = [];
    const strokeStyles: string[] = [];
    let fillStyle = '';
    let strokeStyle = '';
    const scale = jest.fn();
    const canvasContext = {
      scale,
      beginPath: jest.fn(),
      arc: jest.fn(),
      fill: jest.fn(),
      stroke: jest.fn(),
      fillText: jest.fn(),
      moveTo: jest.fn(),
      lineTo: jest.fn(),
      setLineDash: jest.fn(),
      set fillStyle(value: string) {
        fillStyle = value;
        fillStyles.push(value);
      },
      get fillStyle() {
        return fillStyle;
      },
      set strokeStyle(value: string) {
        strokeStyle = value;
        strokeStyles.push(value);
      },
      get strokeStyle() {
        return strokeStyle;
      },
    };
    const getContext = jest
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(canvasContext as never);
    const palettes = {
      light: {
        primary: 'rgb(0, 80, 150)',
        surface: 'rgb(255, 255, 255)',
        onPrimary: 'rgb(255, 255, 255)',
        onSurfaceVariant: 'rgb(40, 50, 60)',
      },
      dark: {
        primary: 'rgb(180, 210, 255)',
        surface: 'rgb(20, 24, 30)',
        onPrimary: 'rgb(10, 20, 30)',
        onSurfaceVariant: 'rgb(190, 200, 210)',
      },
    };
    let activePalette: typeof palettes.light = palettes.light;
    const computedStyle = jest
      .spyOn(window, 'getComputedStyle')
      .mockImplementation((element) => {
        const token = (element as HTMLElement).dataset['routingCanvasColor'];
        const color = token ? activePalette[token as keyof typeof activePalette] : '';
        return { color } as CSSStyleDeclaration;
      });
    const itinerary: RoutingItinerary = {
      id: 'palette-check',
      startTime: '2026-10-16T12:00:00-03:00',
      endTime: '2026-10-16T12:30:00-03:00',
      duration: 1_800,
      transfers: 0,
      walkingDuration: 0,
      walkingDistance: 0,
      legs: [{
        id: 'palette-route',
        mode: 'RAIL',
        from: { latitude: -23.55, longitude: -46.63, label: 'Origem' },
        to: { latitude: -23.56, longitude: -46.7, label: 'Destino' },
        startTime: '2026-10-16T12:00:00-03:00',
        endTime: '2026-10-16T12:30:00-03:00',
        scheduledStartTime: '2026-10-16T12:00:00-03:00',
        scheduledEndTime: '2026-10-16T12:30:00-03:00',
        duration: 1_800,
        realTime: false,
        estimatedTimetable: false,
        intermediateStops: [],
        geometry: {
          points: '_p~iF~ps|U_ulLnnqC_mqNvxq`@',
          precision: 5,
        },
        steps: [],
      }],
    };

    service.getLayer();
    const source = service.getLayer().getSource() as unknown as {
      get(key: string): unknown;
    };
    const canvasFunction = source.get('canvasFunction') as (
      extent: [number, number, number, number],
      resolution: number,
      pixelRatio: number,
      size: [number, number],
      projection: unknown,
    ) => HTMLCanvasElement;

    const renderWithPalette = (palette: typeof palettes.light) => {
      activePalette = palette;
      service.showItinerary(itinerary);
      canvasFunction([0, 0, 200, 100], 1, 1, [200, 100], null);
    };
    renderWithPalette(palettes.light);
    renderWithPalette(palettes.dark);

    expect(fillStyles).toContain(palettes.light.primary);
    expect(fillStyles).toContain(palettes.light.onPrimary);
    expect(fillStyles).toContain(palettes.dark.primary);
    expect(fillStyles).toContain(palettes.dark.onPrimary);
    expect(strokeStyles).toContain(palettes.light.surface);
    expect(strokeStyles).toContain(palettes.dark.surface);
    expect([...fillStyles, ...strokeStyles].every((value) =>
      !value.includes('var(') && !value.includes('light-dark('),
    )).toBe(true);

    computedStyle.mockRestore();
    getContext.mockRestore();
  });
});
