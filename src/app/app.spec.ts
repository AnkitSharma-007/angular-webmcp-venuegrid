import { TestBed } from '@angular/core/testing';
import { App } from './app';

describe('App', () => {
  it('renders the VenueGrid Studio boot text', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const host = fixture.nativeElement as HTMLElement;
    expect(host.textContent).toContain('VenueGrid Studio');
  });
});
