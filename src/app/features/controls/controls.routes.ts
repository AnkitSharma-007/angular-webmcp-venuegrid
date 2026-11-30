import { Routes } from '@angular/router';

/** The controls view has no tools of its own: only the three app-wide tools are available here. */
export const CONTROLS_ROUTES: Routes = [
  {
    path: '',
    loadComponent: () => import('./controls-page/controls-page').then((m) => m.ControlsPage),
  },
];
