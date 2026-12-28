import { SAO_PAULO_CITY, type MunicipalServiceArea } from '@metro/shared/cities';

/**
 * Areas served by the statewide network. These are search metadata only.
 * Membership follows the state metropolitan regions, including Itapetininga
 * in the Sorocaba transport area.
 */
export const serviceAreas: readonly MunicipalServiceArea[] = [
  SAO_PAULO_CITY.serviceArea,
  {
    id: 'baixada-santista',
    name: 'Baixada Santista',
    municipalities: [
      'Bertioga', 'Cubatão', 'Guarujá', 'Itanhaém', 'Mongaguá',
      'Peruíbe', 'Praia Grande', 'Santos', 'São Vicente',
    ],
  },
  {
    id: 'campinas',
    name: 'Região de Campinas',
    municipalities: [
      'Americana', 'Artur Nogueira', 'Campinas', 'Cosmópolis',
      'Engenheiro Coelho', 'Holambra', 'Hortolândia', 'Indaiatuba',
      'Itatiba', 'Jaguariúna', 'Monte Mor', 'Morungaba', 'Nova Odessa',
      'Paulínia', 'Pedreira', 'Santa Bárbara d’Oeste', 'Santo Antônio de Posse',
      'Sumaré', 'Valinhos', 'Vinhedo',
    ],
  },
  {
    id: 'sorocaba',
    name: 'Região de Sorocaba',
    municipalities: [
      'Alambari', 'Alumínio', 'Araçariguama', 'Araçoiaba da Serra', 'Boituva',
      'Capela do Alto', 'Cerquilho', 'Cesário Lange', 'Ibiúna', 'Iperó',
      'Itapetininga', 'Itu', 'Jumirim', 'Mairinque', 'Piedade', 'Pilar do Sul',
      'Porto Feliz', 'Salto', 'Salto de Pirapora', 'São Miguel Arcanjo',
      'São Roque', 'Sarapuí', 'Sorocaba', 'Tapiraí', 'Tatuí', 'Tietê', 'Votorantim',
    ],
  },
  {
    id: 'vale-do-paraiba',
    name: 'Vale do Paraíba e Litoral Norte',
    municipalities: [
      'Aparecida', 'Arapeí', 'Areias', 'Bananal', 'Caçapava', 'Cachoeira Paulista',
      'Campos do Jordão', 'Canas', 'Caraguatatuba', 'Cruzeiro', 'Cunha',
      'Guaratinguetá', 'Igaratá', 'Ilhabela', 'Jacareí', 'Jambeiro', 'Lagoinha',
      'Lavrinhas', 'Lorena', 'Monteiro Lobato', 'Natividade da Serra', 'Paraibuna',
      'Pindamonhangaba', 'Piquete', 'Potim', 'Queluz', 'Redenção da Serra',
      'Roseira', 'Santa Branca', 'Santo Antônio do Pinhal', 'São Bento do Sapucaí',
      'São José do Barreiro', 'São José dos Campos', 'São Luiz do Paraitinga',
      'São Sebastião', 'Silveiras', 'Taubaté', 'Tremembé', 'Ubatuba',
    ],
  },
  {
    id: 'sao-jose-do-rio-preto',
    name: 'Região de São José do Rio Preto',
    municipalities: [
      'Adolfo', 'Bady Bassit', 'Bálsamo', 'Cedral', 'Guapiaçu', 'Ibirá', 'Icém',
      'Ipiguá', 'Irapuã', 'Jaci', 'José Bonifácio', 'Macaubal', 'Mendonça',
      'Mirassol', 'Mirassolândia', 'Monte Aprazível', 'Neves Paulista', 'Nipoã',
      'Nova Aliança', 'Nova Granada', 'Olímpia', 'Onda Verde', 'Orindiúva',
      'Palestina', 'Paulo de Faria', 'Planalto', 'Poloni', 'Potirendaba', 'Sales',
      'São José do Rio Preto', 'Severínia', 'Tanabi', 'Ubarana', 'Uchoa',
      'União Paulista', 'Urupês', 'Zacarias',
    ],
  },
];
