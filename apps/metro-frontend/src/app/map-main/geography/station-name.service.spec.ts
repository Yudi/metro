import { StationNameService } from './station-name.service';

describe('StationNameService', () => {
  const service = new StationNameService();

  it.each([
    ['PEDRO II', 'Pedro II'],
    ['Pedro II', 'Pedro II'],
    ['pedro ii', 'Pedro II'],
    ['Pedro Ii', 'Pedro II'],
    ['PEDRO II Metrô', 'Pedro II'],
    ['Pedro 2º', 'Pedro II'],
    ['AACD-SERVIDOR', 'AACD-Servidor'],
    ['aacd - servidor', 'AACD-Servidor'],
    ['usp leste CPTM', 'USP Leste'],
    ['PUC-CARDOSO DE ALMEIDA', 'PUC-Cardoso de Almeida'],
    ['FAAP-PACAEMBU', 'FAAP-Pacaembu'],
    ['JOÃO PAULO I', 'João Paulo I'],
    ['SÃO PAULO - MORUMBI', 'São Paulo-Morumbi'],
  ])('formats the rail label %j as %j', (name, expected) => {
    expect(service.formatStationName(name, true)).toBe(expected);
  });

  it('preserves bus stop labels', () => {
    expect(service.formatStationName('TERM. PQ. DOM PEDRO II', false)).toBe(
      'TERM. PQ. DOM PEDRO II',
    );
  });
});
