import { DOCUMENT, Injectable, inject } from '@angular/core';

type EventData = Record<string, string | number | boolean>;
type TrackerPayload = Record<string, unknown> & { url?: string; referrer?: string };
type TrackerWindow = Window & {
  umami?: {
    track: (event: (payload: TrackerPayload) => TrackerPayload) => Promise<void>;
  };
};

@Injectable({ providedIn: 'root' })
export class AnalyticsService {
  private readonly document = inject(DOCUMENT);

  track(name: string, data?: EventData): void {
    try {
      const browser = this.document.defaultView as TrackerWindow | null;
      // Search and map links can contain user-entered text or coordinates.
      void browser?.umami?.track((payload) => ({
        ...payload,
        name,
        data,
        url: payload.url?.split(/[?#]/, 1)[0],
        referrer: payload.referrer?.split(/[?#]/, 1)[0],
      })).catch(() => undefined);
    } catch {
      // A blocked or unavailable tracker must never interrupt an interaction.
    }
  }
}
