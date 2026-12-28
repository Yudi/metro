import { getCity } from '@metro/shared/cities';
import { ServiceAreaCatalog } from './service-area-catalog';
import { transitConfig } from './transit-city';

describe('statewide service areas', () => {
  const { areas, city } = transitConfig;

  it.each([
    'GUARULHOS (PARQUE SANTOS DUMONT) - SAO PAULO (METRO PENHA)',
    'MAUA (CENTRO) - SAO CAETANO DO SUL (ESTACAO)',
    'Poá (Terminal - Cidade Kemel) – Guararema (Centro)',
    'Embu-Guaçu - Itapecerica da Serra',
  ])('keeps local municipalities together for %s', (name) => {
    expect(areas.forRoute(name)?.id).toBe(city.serviceArea.id);
  });

  it.each([
    ['SAO VICENTE (JAPUI) - SANTOS (PRACA DOS ANDRADAS)', 'baixada-santista'],
    ['Santos (Rádio Clube) - São Vicente (Estação - VLT)', 'baixada-santista'],
    ['Peruíbe - Praia Grande', 'baixada-santista'],
    ['SANTA BARBARA D OESTE - AMERICANA', 'campinas'],
    ['Itapetininga - Tatuí', 'sorocaba'],
    ['Caçapava (Rodoviária) - Taubaté (João dos Santos)', 'vale-do-paraiba'],
    ['Ipiguá - São José do Rio Preto', 'sao-jose-do-rio-preto'],
  ])('recognizes %s without creating an app city', (name, id) => {
    const area = areas.forRoute(name);
    expect(area?.id).toBe(id);
    expect(getCity(id)).toBeUndefined();
  });

  it.each([
    'São Paulo (Centro) - Santos (Centro)',
    'Terminal Santos - São Vicente',
    'Santos-Imigrantes - Santos Dumont',
    'Rua São Paulo - Santos',
    'Guarujá (Centro) - Desconhecido',
    'Santos',
    '',
    undefined,
  ])('keeps ambiguous or mixed routes unlabelled for %s', (name) => {
    expect(areas.forRoute(name)).toBeUndefined();
  });

  it('checks an explicit municipality and state in addresses', () => {
    expect(areas.forAddress('Av. São Paulo, 851 - Jardim Cascata, Mongaguá - SP, 11730-000, Brasil')?.name)
      .toBe('Baixada Santista');
    expect(areas.forAddress('R. Santos, 42, Santo André - SP')?.id).toBe(city.serviceArea.id);
    expect(areas.forAddress('Rua Santos, 42')).toBeUndefined();
    expect(areas.forAddress('Santo André - PB')).toBeUndefined();
    expect(areas.forAddress('Centro, Pirapora do Bom Jesus - SP, Brasil, Araçariguama - SP')).toBeUndefined();
    expect(areas.forAddress('Rodovia Castelo Branco, Araçariguama - SP', null, city.serviceArea.id)).toBeUndefined();
    expect(areas.forAddress('Rua das Flores, 123', null, 'baixada-santista')?.name).toBe('Baixada Santista');
    expect(areas.forAddress('VLT - Estação Mauá')).toBeUndefined();
  });

  it('rejects ambiguous municipality assignments within one state', () => {
    expect(() => new ServiceAreaCatalog('XX', [
      { id: 'one', name: 'A', municipalities: ['São José'] },
      { id: 'two', name: 'B', municipalities: ['sao jose'] },
    ])).toThrow('Ambiguous municipality');
  });
});
