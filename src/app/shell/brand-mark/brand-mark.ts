import { ChangeDetectionStrategy, Component } from '@angular/core';

/** The VenueGrid emblem: a 2x2 drafting grid with the first cell filled in cobalt. */
@Component({
  selector: 'vg-brand-mark',
  templateUrl: './brand-mark.html',
  styleUrl: './brand-mark.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BrandMark {}
