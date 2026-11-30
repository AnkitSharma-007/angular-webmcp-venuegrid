import { TestBed } from '@angular/core/testing';
import { BrandMark } from './brand-mark';

describe('BrandMark', () => {
  it('draws a 2x2 grid with only the first cell filled', async () => {
    const fixture = TestBed.createComponent(BrandMark);
    await fixture.whenStable();
    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelectorAll('rect')).toHaveLength(4);
    expect(host.querySelectorAll('.cell-filled')).toHaveLength(1);
    expect(host.querySelectorAll('.cell-line')).toHaveLength(3);
  });

  it('is decorative for assistive technology', async () => {
    const fixture = TestBed.createComponent(BrandMark);
    await fixture.whenStable();
    const svg = (fixture.nativeElement as HTMLElement).querySelector('svg');
    expect(svg?.getAttribute('aria-hidden')).toBe('true');
    expect(svg?.getAttribute('width')).toBe('22');
  });
});
