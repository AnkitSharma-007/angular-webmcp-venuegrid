import { provideExperimentalWebMcpTools } from '@angular/core';
import { Routes } from '@angular/router';
import { STUDIO_TOOLS } from './studio-tools';

export const STUDIO_ROUTES: Routes = [
  {
    path: '',
    // The studio's route-scoped tools register when the route is entered and unregister when it
    // is left.
    providers: [provideExperimentalWebMcpTools(STUDIO_TOOLS)],
    loadComponent: () => import('./studio-page/studio-page').then((m) => m.StudioPage),
  },
];
