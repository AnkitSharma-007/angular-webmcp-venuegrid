import {
  ApplicationConfig,
  inject,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
  provideZonelessChangeDetection,
} from '@angular/core';
import { MatIconRegistry } from '@angular/material/icon';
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
    // Icons are Material Symbols (loaded in index.html), not the default Material Icons font.
    provideAppInitializer(() => {
      inject(MatIconRegistry).setDefaultFontSetClass('material-symbols-outlined');
    }),
  ],
};
