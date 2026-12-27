import type { RoutingBusAlternative, RoutingLeg } from '@metro/shared/routing-contracts';
import { getContrastColor, getRailLineByCode } from '@metro/shared/utils';

type Service = RoutingLeg | RoutingBusAlternative;

function hex(value?: string): string | undefined {
  const digits = value?.trim().replace(/^#/, '');
  return digits && /^[a-f\d]{6}$/i.test(digits) ? '#' + digits : undefined;
}

export function journeyColor(service: Service, fallback = '#526276'): string {
  const supplied = hex(service.routeColor);
  if (supplied) return supplied;
  if ('mode' in service && service.mode === 'RAIL') {
    for (const name of [service.railGuidance?.lineCode, service.routeShortName]) {
      const match = /^L(\d+)(?:\s*-.*)?$/i.exec(name?.trim() ?? '');
      const line = match && getRailLineByCode(Number(match[1]));
      if (line) return line.colorHex;
    }
  }
  return fallback;
}

export function journeyTextColor(service: Service): string {
  return getContrastColor(journeyColor(service));
}

// Keep the exact route color on the map. Give small labels and icons a
// little margin above WCAG AA when the original fill is a midtone.
export function journeyBadgeColor(service: Service): string {
  const color = journeyColor(service);
  const whiteText = getContrastColor(color) === '#ffffff';
  const channels = [1, 3, 5].map((offset) => parseInt(color.slice(offset, offset + 2), 16));
  const linear = channels.map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  const ratio = whiteText ? 1.05 / (luminance + 0.05) : (luminance + 0.05) / 0.05;
  if (ratio >= 5) return color;

  const target = whiteText ? 0.16 : 0.2;
  const adjusted = linear.map((value) => {
    const mixed = whiteText
      ? value * target / luminance
      : value + (1 - value) * (target - luminance) / (1 - luminance);
    const encoded = mixed <= 0.0031308 ? 12.92 * mixed : 1.055 * mixed ** (1 / 2.4) - 0.055;
    return Math.round(255 * encoded);
  });
  return 'rgb(' + adjusted.join(', ') + ')';
}
