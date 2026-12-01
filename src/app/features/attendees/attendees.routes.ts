import { provideExperimentalWebMcpTools } from '@angular/core';
import { Routes } from '@angular/router';
import { ATTENDEE_TOOLS } from './attendee-tools';

export const ATTENDEES_ROUTES: Routes = [
  {
    path: '',
    // The attendees view's route-scoped tools register when the route is entered and unregister
    // when it is left.
    providers: [provideExperimentalWebMcpTools(ATTENDEE_TOOLS)],
    loadComponent: () => import('./attendees-page/attendees-page').then((m) => m.AttendeesPage),
  },
];
