import { DOCUMENT } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AnalyticsService } from './analytics.service';

describe('AnalyticsService', () => {
  function createService(defaultView: object | null): AnalyticsService {
    TestBed.configureTestingModule({
      providers: [{ provide: DOCUMENT, useValue: { defaultView } }],
    });
    return TestBed.inject(AnalyticsService);
  }

  it('sends event data while removing queries and fragments from URLs', () => {
    const defaults = {
      website: 'metro-test',
      url: 'https://metro.example/app/sp/mapa?selection=123#position',
      referrer: 'https://metro.example/app/sp/busca/rail-station/123?q=search-text',
    };
    const send = jest.fn();
    const track = async (event: (payload: typeof defaults) => unknown) =>
      send(event(defaults));
    const service = createService({ umami: { track } });

    service.track('map-layer-toggled', { layer: 'rail-routes', visible: false });

    expect(send).toHaveBeenCalledWith({
      website: 'metro-test',
      url: 'https://metro.example/app/sp/mapa',
      referrer: 'https://metro.example/app/sp/busca/rail-station/123',
      name: 'map-layer-toggled',
      data: { layer: 'rail-routes', visible: false },
    });
  });

  it.each([null, {}])('tolerates an unavailable tracker', (defaultView) => {
    expect(() => createService(defaultView).track('map-layer-settings-opened')).not.toThrow();
  });

  it('tolerates tracker errors', async () => {
    const track = jest.fn()
      .mockImplementationOnce(() => { throw new Error('tracker failure'); })
      .mockRejectedValueOnce(new Error('network failure'));
    const service = createService({ umami: { track } });

    expect(() => service.track('map-layer-settings-opened')).not.toThrow();
    service.track('map-layer-settings-opened');
    await Promise.resolve();
    expect(track).toHaveBeenCalledTimes(2);
  });
});
