import { Service, computed, inject, signal } from '@angular/core';
import { FloorPlanStore } from '../../core/state/floor-plan-store';
import {
  DEFAULT_VIEWPORT,
  fitView,
  zoomAt,
  type ContainerSize,
  type Viewport,
} from './canvas-viewport';

/** Zoom factor of the dock's zoom buttons and the `+` / `-` shortcuts. */
export const ZOOM_STEP = 1.25;

/**
 * Pan, zoom and container size of the floor canvas, shared by the canvas, its dock and the studio
 * page's shortcuts. The studio page provides one instance; it is never a root singleton, so every
 * canvas starts from its own view.
 */
@Service({ autoProvided: false })
export class CanvasViewportState {
  private readonly floorPlan = inject(FloorPlanStore);

  private readonly viewportState = signal<Viewport>({ ...DEFAULT_VIEWPORT });
  private readonly containerState = signal<ContainerSize>({ width: 0, height: 0 });

  /** True until the person pans or zooms; then the view stays where they put it. Fit view resets it. */
  private autoFit = true;

  readonly viewport = this.viewportState.asReadonly();
  readonly container = this.containerState.asReadonly();
  readonly zoom = computed(() => this.viewportState().zoom);
  /** The zoom as the dock shows it, for example `94`. */
  readonly zoomPercent = computed(() => Math.round(this.viewportState().zoom * 100));
  /** False until the canvas has measured itself, so nothing fits against a 0 × 0 container. */
  readonly hasSize = computed(
    () => this.containerState().width > 0 && this.containerState().height > 0,
  );

  setViewport(viewport: Viewport): void {
    this.autoFit = false;
    this.viewportState.set({ ...viewport });
  }

  /**
   * Records the size of the canvas. While the person has not panned or zoomed, the whole room is
   * fitted again, so opening the inspector or resizing the window never crops the floor.
   */
  setContainer(size: ContainerSize): void {
    this.containerState.set({ width: size.width, height: size.height });
    if (this.autoFit) this.fit();
  }

  /** Zooms around the center of the canvas, as the dock buttons and shortcuts do. */
  zoomBy(factor: number): void {
    const { width, height } = this.containerState();
    this.zoomAround(factor, { x: width / 2, y: height / 2 });
  }

  /** Zooms around a point in container px, as Ctrl/⌘ + wheel does. */
  zoomAround(factor: number, anchor: { x: number; y: number }): void {
    this.autoFit = false;
    this.viewportState.update((vp) => zoomAt(vp, factor, anchor));
  }

  /** Shows the whole room, centered. Does nothing until the canvas has a size. */
  fit(): void {
    if (!this.hasSize()) return;
    this.autoFit = true;
    this.viewportState.set(fitView(this.containerState(), this.floorPlan.venue()));
  }
}
