import {
  ApplicationConfig,
  provideBrowserGlobalErrorListeners,
  provideZonelessChangeDetection,
} from '@angular/core';
import { provideExperimentalWebMcpForms } from '@angular/forms/signals';
import {
  provideRouter,
  withAutoCleanupInjectors,
  withComponentInputBinding,
} from '@angular/router';
import { routes } from './app.routes';
import { provideAppWebMcpTools } from './core/webmcp/app-tools';

export const appConfig: ApplicationConfig = {
  providers: [
    provideZonelessChangeDetection(),
    provideBrowserGlobalErrorListeners(),
    // Leaving a route destroys its injector, which also unregisters the tools it declared.
    provideRouter(routes, withAutoCleanupInjectors(), withComponentInputBinding()),
    provideAppWebMcpTools(),
    provideExperimentalWebMcpForms(),
  ],
};
