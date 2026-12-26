import { toTitleCase } from './station-name.utils';

describe('toTitleCase', () => {
  it.each([
    ['PEDRO II', 'Pedro II'],
    ['Pedro II', 'Pedro II'],
    ['pedro ii', 'Pedro II'],
    ['JOÃO PAULO I', 'João Paulo I'],
    ['DOM JOÃO VI', 'Dom João VI'],
    ['DOM PEDRO IV', 'Dom Pedro IV'],
    ['AACD-SERVIDOR', 'AACD-Servidor'],
    ['aacd-servidor', 'AACD-Servidor'],
    ['USP LESTE', 'USP Leste'],
    ['usp leste', 'USP Leste'],
    ['PUC-CARDOSO DE ALMEIDA', 'PUC-Cardoso de Almeida'],
    ['FAAP-PACAEMBU', 'FAAP-Pacaembu'],
    ['SÃO PAULO-MORUMBI', 'São Paulo-Morumbi'],
    ['FRANCO DA ROCHA', 'Franco da Rocha'],
    ['VILA DAS BELEZAS', 'Vila das Belezas'],
    ['BRÁS', 'Brás'],
    ['VILA MADALENA', 'Vila Madalena'],
    ['CEASA', 'Ceasa'],
    ['GUARULHOS-CECAP', 'Guarulhos-Cecap'],
    ['', ''],
  ])('formats %j as %j', (name, expected) => {
    expect(toTitleCase(name)).toBe(expected);
  });
});
