import { Routes } from '@angular/router';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'studio' },
  {
    path: 'studio',
    loadChildren: () => import('./features/studio/studio.routes').then((m) => m.STUDIO_ROUTES),
  },
  {
    path: 'attendees',
    loadChildren: () =>
      import('./features/attendees/attendees.routes').then((m) => m.ATTENDEES_ROUTES),
  },
  {
    path: 'controls',
    loadChildren: () =>
      import('./features/controls/controls.routes').then((m) => m.CONTROLS_ROUTES),
  },
  { path: '**', redirectTo: 'studio' },
];
