import { Routes } from '@angular/router';

export const ATTENDEES_ROUTES: Routes = [
  {
    path: '',
    // The attendees view's route-scoped tools go here. They register when the route is entered
    // and unregister when it is left.
    providers: [],
    loadComponent: () => import('./attendees-page/attendees-page').then((m) => m.AttendeesPage),
  },
];
