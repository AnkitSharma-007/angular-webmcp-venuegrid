import { provideExperimentalWebMcpTools } from '@angular/core';
import { provideExperimentalWebMcpForms } from '@angular/forms/signals';
import { Routes } from '@angular/router';
import { ATTENDEE_TOOLS } from './attendee-tools';

export const ATTENDEES_ROUTES: Routes = [
  {
    path: '',
    // The attendees view's route-scoped tools register when the route is entered and unregister
    // when it is left. The Signal Forms tool support is provided here too: this is the only view
    // with a Signal Form, and importing it in `app.config.ts` would pull `@angular/forms` into the
    // first paint.
    providers: [provideExperimentalWebMcpTools(ATTENDEE_TOOLS), provideExperimentalWebMcpForms()],
    loadComponent: () => import('./attendees-page/attendees-page').then((m) => m.AttendeesPage),
  },
];
