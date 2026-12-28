import { cityWebsiteUrl, type SupportedCity } from '@metro/shared/cities';
import { cityApps, hasCityPage } from '../cities/city-apps';

export interface MenuDestination {
  label: string;
  icon: string;
  route?: string;
  url?: string;
  queryParams?: Record<string, string>;
  keywords?: string;
}

/** Edit menu links here; the omnibox searches the same destinations. */
export function menuDestinations(
  city: SupportedCity,
): Record<string, MenuDestination[]> {
  const { presentation } = cityApps[city.id];
  const sections: Record<string, MenuDestination[]> = {
    Mapa: presentation.mapShortcuts,
    Configurações: [
      {
        label: 'Notificações',
        icon: 'notifications',
        route: '/notifications',
      },
      {
        label: 'Favoritos',
        icon: 'favorite',
        route: '/favoritos',
      },
    ],
    Histórico: [
      {
        label: 'Ocorrências',
        icon: 'history',
        route: '/historico/ocorrencias',
      },
      {
        label: 'Intervalos',
        icon: 'schedule',
        route: '/historico/intervalos',
      },
    ],
    null: [
      {
        label: 'Telefones úteis',
        icon: 'contact_phone',
        route: '/telefones',
      },
      {
        label: 'Sobre',
        icon: 'info',
        route: '/sobre',
      },
      ...presentation.links,
      {
        label: 'Política de privacidade',
        icon: 'privacy_tip',
        url: 'https://yudi.com.br/privacy-policy',
      },
      {
        label: 'Versão leve (lite)',
        icon: 'bolt',
        url: cityWebsiteUrl('lite', city),
      },
    ],
  };
  return Object.fromEntries(
    Object.entries(sections).flatMap(([name, destinations]) => {
      const items = destinations.filter((item) =>
        item.route === undefined || hasCityPage(city, item.route),
      );
      return items.length ? [[name, items]] : [];
    }),
  );
}

const PAGE_DESTINATIONS: MenuDestination[] = [
  {
    label: 'Estado das linhas',
    icon: 'railway_alert',
    route: '',
    keywords: 'inicio operacao metro trem status',
  },
  {
    label: 'Painel',
    icon: 'dashboard',
    route: '/painel',
    keywords: 'indicadores dados estatisticas',
  },
  {
    label: 'Próximos trens',
    icon: 'schedule',
    route: '/proximo-trem',
    keywords: 'chegadas horarios estacoes',
  },
  {
    label: 'Mapa',
    icon: 'map',
    route: '/mapa',
    keywords: 'onibus linhas pontos paradas itinerarios',
  },
  {
    label: 'Menu',
    icon: 'menu',
    route: '/menu',
    keywords: 'login conta entrar configuracoes',
  },
];

const ADMIN_PAGE_DESTINATIONS: MenuDestination[] = [
  {
    label: 'Administração',
    icon: 'admin_panel_settings',
    route: '/admin',
    keywords: 'administradores imagens direitos autorais',
  },
];

export function searchDestinations(
  city: SupportedCity,
  isAdmin = false,
): MenuDestination[] {
  return [
    ...PAGE_DESTINATIONS.filter((item) => hasCityPage(city, item.route ?? '')),
    ...(isAdmin && hasCityPage(city, 'admin') ? ADMIN_PAGE_DESTINATIONS : []),
    ...Object.values(menuDestinations(city)).flat(),
  ];
}

function normalize(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR')
    .trim();
}

export function matchDestinations(
  query: string,
  destinations: MenuDestination[],
): MenuDestination[] {
  const normalized = normalize(query);
  if (!normalized) return [];
  const words = normalized.split(/\s+/);
  return destinations
    .map((item, index) => {
      const label = normalize(item.label);
      const searchable = normalize(
        `${item.label} ${item.route ?? ''} ${item.keywords ?? ''}`,
      );
      const rank =
        label === normalized ? 0 : label.startsWith(normalized) ? 1 : 2;
      return {
        item,
        index,
        rank,
        matches: words.every((word) => searchable.includes(word)),
      };
    })
    .filter((entry) => entry.matches)
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.item);
}
