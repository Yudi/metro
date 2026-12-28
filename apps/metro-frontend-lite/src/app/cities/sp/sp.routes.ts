import { Route } from '@angular/router';

export const routes: Route[] = [
  {
    path: '',
    data: { clientRender: true },
    pathMatch: 'full',
    loadComponent: () => import('../../home/home').then((m) => m.Home),
  },
  {
    path: 'painel',
    data: { clientRender: true, menuLabel: 'Painel', menuOrder: 1 },
    loadComponent: () =>
      import('../../sp/dashboard/dashboard').then((m) => m.Dashboard),
  },
  {
    path: 'estado',
    data: { menuLabel: 'Estado dos trens e dos metrôs', menuOrder: 2 },
    loadComponent: () => import('../../sp/status/status').then((m) => m.Status),
  },
  {
    path: 'telefones',
    data: { menuLabel: 'Telefones úteis', menuOrder: 4 },
    loadComponent: () =>
      import('../../sp/contacts/contacts').then((m) => m.Contacts),
  },
  {
    path: 'proxima-chegada',
    data: { menuLabel: 'Próxima chegada', menuOrder: 3 },
    loadComponent: () => import('../../sp/search/search').then((m) => m.Search),
  },
];
