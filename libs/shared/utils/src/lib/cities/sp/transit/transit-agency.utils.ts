/**
 * Transit agency identifiers
 */
export enum TransitAgency {
  METRO = 'metro',
  MOTIVA = 'motiva',
  VIAQUATRO = 'viaquatro',
  VIAMOBILIDADE = 'viamobilidade',
  LINHAUNI = 'linhauni',
  TICTRENS = 'tictrens',
  TRIVIATRENS = 'triviatrens',
  CPTM = 'cptm',
  SPTRANS = 'sptrans',
  ARTESP = 'artesp',
}

export type RailAgency = Exclude<
  TransitAgency,
  TransitAgency.SPTRANS | TransitAgency.ARTESP
>;

/**
 * Temporary switch for the live data still sourced through the former CPTM
 * integration on Trivia Trens lines.
 */
export const TRIVIATRENS_LIVE_DATA_ENABLED = true;

export type AgenciesData = Record<
  TransitAgency,
  {
    name: string;
    shortName: string;
    type?: 'rail' | 'bus';
    contact: {
      phones: Array<{
        number: string;
        title: string;
        description?: string;
        whatsapp: boolean;
        sms: boolean;
      }>;
      site: string;
      additionalInformation?: string;
    };
  }
>;

export const AGENCIES_DATA: AgenciesData = {
  [TransitAgency.METRO]: {
    name: 'Companhia do Metropolitano de São Paulo',
    shortName: 'Metrô',
    type: 'rail',
    contact: {
      phones: [
        {
          number: '08007707722',
          title: 'Central de Informações',
          description: '5h às 0h',
          whatsapp: false,
          sms: false,
        },
        {
          number: '+5511973332252',
          title: 'SMS Segurança 24h',
          description: 'Para ocorrências de segurança ou emergências',
          whatsapp: true,
          sms: true,
        },
      ],
      site: 'https://www.metro.sp.gov.br/',
      additionalInformation:
        'Comunique ocorrências pelo Metrô Conecta ou pelo SMS Segurança, conforme a natureza do relato. Em caso de necessidade de auxílio imediato, procure um funcionário do Metrô. Para informações, solicitações e reclamações, utilize a Central de Informações ou o Fale Conosco.',
    },
  },
  [TransitAgency.MOTIVA]: {
    name: 'Motiva',
    shortName: 'Motiva',
    type: 'rail',
    contact: {
      phones: [
        {
          number: '+5511912776323',
          title: 'Atendimento por WhatsApp',
          description: 'Seg a Sex das 6h30 às 22h\nSáb e Dom das 8h às 18h',
          whatsapp: true,
          sms: false,
        },
        {
          number: '08007707100',
          title: 'Central de Atendimento - Linha 4',
          whatsapp: false,
          sms: false,
        },
        {
          number: '08007707106',
          title: 'Central de Atendimento - Linha 5',
          whatsapp: false,
          sms: false,
        },
      ],
      site: 'https://trilhos.motiva.com.br/',
    },
  },
  [TransitAgency.VIAQUATRO]: {
    name: 'ViaQuatro',
    shortName: 'ViaQuatro',
    type: 'rail',

    contact: {
      phones: [
        {
          number: '+5511912776323',
          title: 'Atendimento por WhatsApp',
          description: 'Seg a Sex das 6h30 às 22h\nSáb e Dom das 8h às 18h',
          whatsapp: true,
          sms: false,
        },
        {
          number: '08007707100',
          title: 'Central de Atendimento',
          whatsapp: false,
          sms: false,
        },
      ],
      site: 'https://trilhos.motiva.com.br/viaquatro/',
    },
  },
  [TransitAgency.VIAMOBILIDADE]: {
    name: 'ViaMobilidade',
    shortName: 'ViaMobilidade',
    type: 'rail',
    contact: {
      phones: [
        {
          number: '+5511912776323',
          title: 'Atendimento por WhatsApp',
          description: 'Seg a Sex das 6h30 às 22h\nSáb e Dom das 8h às 18h',
          whatsapp: true,
          sms: false,
        },
        {
          number: '08007707106',
          title: 'Central de Atendimento',
          whatsapp: false,
          sms: false,
        },
      ],
      site: 'https://www.viamobilidade.com.br/',
    },
  },
  [TransitAgency.LINHAUNI]: {
    name: 'LinhaUni',
    shortName: 'LinhaUni',
    type: 'rail',
    contact: {
      phones: [
        {
          number: '08005803172',
          title: 'Central de Atendimento',
          whatsapp: false,
          sms: false,
        },
      ],
      site: 'https://www.linhauni.com.br/',
    },
  },
  [TransitAgency.TICTRENS]: {
    name: 'TicTrens',
    shortName: 'TicTrens',
    type: 'rail',
    contact: {
      phones: [
        {
          number: '+5511919762794',
          title: 'Atendimento por WhatsApp',
          description: 'Seg a Sex das 6h30 às 22h\nSáb e Dom das 8h às 18h',
          whatsapp: true,
          sms: false,
        },
        {
          number: '08000070670',
          title: 'Central de Atendimento',
          whatsapp: false,
          sms: false,
        },
      ],
      site: 'https://tictrens.com.br/',
    },
  },
  [TransitAgency.TRIVIATRENS]: {
    name: 'Trivia Trens',
    shortName: 'Trivia Trens',
    type: 'rail',
    contact: {
      phones: [
        {
          number: '08000746733',
          title: 'Central de Atendimento',
          whatsapp: true,
          sms: false,
        },
      ],
      site: 'https://triviatrens.com.br/',
    },
  },
  [TransitAgency.CPTM]: {
    name: 'Companhia Paulista de Trens Metropolitanos',
    shortName: 'CPTM',
    type: 'rail',
    contact: {
      phones: [
        {
          number: '08000550121',
          whatsapp: false,
          title: 'Central de Relacionamento',
          sms: false,
        },
        {
          title: 'Atendimento por WhatsApp',
          number: '+5511997677030',
          description: '24h',
          whatsapp: true,
          sms: false,
        },
      ],
      site: 'https://www.cptm.sp.gov.br/',
    },
  },
  [TransitAgency.SPTRANS]: {
    name: 'São Paulo Transporte',
    shortName: 'SPTrans',
    type: 'bus',

    contact: {
      phones: [
        {
          number: '156',
          title: 'Prefeitura - Atendimento ao Cidadão',
          whatsapp: false,
          sms: false,
        },
      ],
      site: 'https://www.sptrans.com.br/',
    },
  },
  [TransitAgency.ARTESP]: {
    name: 'Agência de Transporte do Estado de São Paulo',
    shortName: 'Artesp',
    type: 'bus',
    contact: {
      phones: [
        {
          number: '08007278377',
          title: 'Central de atendimento',
          whatsapp: false,
          sms: false,
        },
      ],
      site: 'https://www.artesp.sp.gov.br/',
    },
  },
};
/**
 * Gets the icon path for a transit agency
 * @param agency - The transit agency identifier
 * @returns The relative path to the agency icon
 */
export function getAgencyIconPath(agency: TransitAgency): string {
  return `/app/shared/agencies/${agency}.svg`;
}

/**
 * Gets the fallback icon path when no agency is specified
 * @returns The relative path to the fallback icon
 */
export function getFallbackIconPath(): string {
  return '/app/icons/favicon.png';
}
