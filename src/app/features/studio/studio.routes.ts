import { Routes } from '@angular/router';

export const STUDIO_ROUTES: Routes = [
  {
    path: '',
    // The studio's route-scoped tools go here. They register when the route is entered and
    // unregister when it is left.
    providers: [],
    loadComponent: () => import('./studio-page/studio-page').then((m) => m.StudioPage),
  },
];
