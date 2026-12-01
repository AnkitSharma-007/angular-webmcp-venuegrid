import type { Route, Routes } from '@angular/router';
import { routes } from './app.routes';
import { AttendeesPage } from './features/attendees/attendees-page/attendees-page';
import { ATTENDEES_ROUTES } from './features/attendees/attendees.routes';
import { ControlsPage } from './features/controls/controls-page/controls-page';
import { CONTROLS_ROUTES } from './features/controls/controls.routes';
import { StudioPage } from './features/studio/studio-page/studio-page';
import { STUDIO_ROUTES } from './features/studio/studio.routes';

const byPath = (path: string): Route => {
  const route = routes.find((candidate) => candidate.path === path);
  if (!route) throw new Error(`No route "${path}"`);
  return route;
};

async function load(path: string): Promise<Routes> {
  const { loadChildren } = byPath(path);
  if (typeof loadChildren !== 'function') throw new Error(`"${path}" is not lazy`);
  return (await loadChildren()) as Routes;
}

describe('app routes', () => {
  it('redirects the empty path and every unknown path to the studio', () => {
    expect(byPath('')).toMatchObject({ pathMatch: 'full', redirectTo: 'studio' });
    expect(byPath('**')).toMatchObject({ redirectTo: 'studio' });
  });

  it('loads each feature lazily', async () => {
    expect(await load('studio')).toBe(STUDIO_ROUTES);
    expect(await load('attendees')).toBe(ATTENDEES_ROUTES);
    expect(await load('controls')).toBe(CONTROLS_ROUTES);
  });

  it.each([
    ['studio', STUDIO_ROUTES, StudioPage],
    ['attendees', ATTENDEES_ROUTES, AttendeesPage],
    ['controls', CONTROLS_ROUTES, ControlsPage],
  ])(
    '%s has a single empty-path route that lazy-loads its page',
    async (_view, featureRoutes, page) => {
      expect(featureRoutes).toHaveLength(1);
      const [route] = featureRoutes;
      expect(route.path).toBe('');
      expect(typeof route.loadComponent).toBe('function');
      expect(await (route.loadComponent as () => Promise<unknown>)()).toBe(page);
    },
  );

  it.each([
    ['studio', STUDIO_ROUTES, 1],
    ['attendees', ATTENDEES_ROUTES, 2],
  ])(
    '%s provides its route-scoped tools (and, for attendees, Signal Forms support): %i provider sets',
    (_view, featureRoutes, providerCount) => {
      expect(featureRoutes[0].providers).toHaveLength(providerCount);
    },
  );
});
