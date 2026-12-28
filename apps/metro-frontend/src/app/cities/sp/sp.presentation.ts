import { SAO_PAULO_CITY } from '@metro/shared/cities';
import type { CityPresentation } from '../city-apps';

export const spPresentation: CityPresentation = {
  searchExample: 'Ex.: 477A ou Pinheiros',
  mapShortcuts: [
    {
      label: 'Metrô e trem',
      icon: 'train',
      route: '/mapa',
      queryParams: {
        subwayStations: '1',
        subwayRoutes: '1',
        bike: '0',
        lat: String(SAO_PAULO_CITY.map.center.latitude),
        lon: String(SAO_PAULO_CITY.map.center.longitude),
        z: String(SAO_PAULO_CITY.map.zoom),
      },
    },
    {
      label: 'Bicicletas',
      icon: 'directions_bike',
      route: '/mapa',
      queryParams: {
        bike: '1',
        subwayStations: '0',
        subwayRoutes: '0',
        lat: '-23.571447',
        lon: '-46.676697',
        z: '14',
      },
    },
    {
      label: 'Circulares USP',
      icon: 'school',
      route: '/mapa',
      queryParams: {
        subwayStations: '1',
        subwayRoutes: '1',
        bike: '0',
        lat: '-23.56216',
        lon: '-46.72652',
        z: '15',
        busRoutes: '8082-10,8083-10,8084-10,8085-10,8012-10,8022-10',
      },
    },
  ],
  links: [
    {
      label: 'Mapa de criminalidade de São Paulo',
      icon: 'local_police',
      url: 'https://criminalidade.yudi.com.br',
    },
  ],
  dataSources: [
    { subject: 'Estado dos trilhos', attribution: 'respectivos operadores' },
    { subject: 'Próximo trem', attribution: 'respectivos operadores' },
    { subject: 'Estações e traçado dos trilhos', attribution: 'GeoSampa - Prefeitura de São Paulo' },
    { subject: 'Linhas de ônibus', attribution: 'respectivos operadores' },
    { subject: 'Estações de bicicleta', attribution: 'Lyft Urban Solutions' },
  ],
};
