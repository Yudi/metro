import { mapTypesenseSearchResponse } from './typesense-search.mapper';
import { BUS_TERMINAL_SUMMARY_FIXTURE } from '@metro/shared/bus-terminal-contracts';

describe('mapTypesenseSearchResponse', () => {
  it('preserves external service areas and the order of routes, stops and terminals', () => {
    const serviceArea = { id: 'baixada-santista', name: 'Baixada Santista' };
    const data = mapTypesenseSearchResponse('Santos', [
      {
        __typename: 'SearchBusRoute', route_id: 'artesp:902', route_short_name: '902',
        route_long_name: 'São Vicente - Santos', route_color: '', route_text_color: '',
        favoriteCode: 'direction', serviceArea,
      },
      {
        __typename: 'SearchBusStop', stop_id: 'artesp:123', stop_name: 'Centro',
        stop_lat: -23.96, stop_lon: -46.33, serviceArea,
      },
      {
        ...BUS_TERMINAL_SUMMARY_FIXTURE, __typename: 'SearchBusTerminal',
        terminalLatitude: -23.96, terminalLongitude: -46.33, serviceArea,
      },
    ]);
    expect(data.results.map(({ document }) => document.id)).toEqual([
      'direction', 'artesp:123', BUS_TERMINAL_SUMMARY_FIXTURE.id,
    ]);
    expect(data.results.every(({ document }) => document.serviceArea === serviceArea)).toBe(true);
  });

  it('preserves the terminal summary and every member without turning its center into a stop', () => {
    const terminal = BUS_TERMINAL_SUMMARY_FIXTURE;
    const result = mapTypesenseSearchResponse(terminal.name, [{
      ...terminal,
      __typename: 'SearchBusTerminal',
      terminalLatitude: terminal.latitude,
      terminalLongitude: terminal.longitude,
    }]);
    expect(result.results[0]).toEqual({ type: 'terminal', document: terminal });
  });
  it('preserves result order and transit identities without search metadata', () => {
    const route = {
      route_id: 'artesp:001',
      route_short_name: '001',
      route_long_name: 'Terminal Central',
      route_color: '123456',
      route_text_color: 'ffffff',
      sourceAgency: 'artesp',
      sourceId: '001',
      supportsRealtime: false,
      fares: [{ price: 5, currency: 'BRL' }],
    };
    const response = mapTypesenseSearchResponse('central', [
      { __typename: 'SearchBusRoute', ...route },
      {
        __typename: 'SearchBusStop',
        stop_id: 'artesp:stop',
        stop_name: 'Terminal Central',
        stop_lat: -23.5,
        stop_lon: -46.6,
        sourceAgency: 'artesp',
        sourceId: 'stop',
        platformCode: '2',
        mergedStopIds: ['artesp:stop', 'artesp:other'],
        routes: [{ id: 'route-row', ...route }],
      },
      {
        __typename: 'SearchRailLine',
        line_code: 'L1',
        line_fullname: 'Linha 1 - Azul',
      },
      {
        __typename: 'SearchRailStation',
        station_code: 'rail-central',
        station_name: 'Central',
        station_aliases: ['Azul'],
        railLatitude: -23.6,
        railLongitude: -46.7,
      },
      {
        __typename: 'SearchBikeStation',
        station_id: 'bike-central',
        station_name: 'Bicicletas Central',
        bikeLatitude: -23.7,
        bikeLongitude: -46.8,
      },
    ]);

    expect(response.results.map((result) => result.document.id)).toEqual([
      'artesp:001',
      'artesp:stop',
      'L1',
      'rail-central',
      'bike-central',
    ]);
    expect(response.results[0].document).toMatchObject(route);
    expect(response.results[1].document).toMatchObject({
      platformCode: '2',
      mergedStopIds: ['artesp:stop', 'artesp:other'],
      routes: [{ id: 'route-row', ...route }],
    });
    expect(response.results[3].document).toMatchObject({
      is_subway_station: true,
      stop_lat: -23.6,
      stop_lon: -46.7,
    });
    expect(response.results[4].document).toMatchObject({ source: 'bike' });
  });
  it('keeps opposite destinations as separate map search identities', () => {
    const base = {
      __typename: 'SearchBusRoute' as const,
      route_id: 'feed-route', route_short_name: '001', route_long_name: 'A - B',
      route_color: '', route_text_color: '',
    };
    const response = mapTypesenseSearchResponse('001', [
      { ...base, favoriteCode: 'saved-outbound', destination: 'Terminal B', directionId: 0 },
      { ...base, favoriteCode: 'saved-inbound', destination: 'Terminal A', directionId: 1 },
    ]);
    expect(response.results.map((result) => result.document.id)).toEqual(['saved-outbound', 'saved-inbound']);
    expect(response.results[1].document).toMatchObject({ route_id: 'feed-route', destination: 'Terminal A' });
  });

});
