export type PointerEventType = 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel';

export interface SyntheticPointer {
  clientX?: number;
  clientY?: number;
  shiftKey?: boolean;
  pointerId?: number;
  button?: number;
}

/** Builds a bubbling, cancelable pointer event (jsdom has no layout, so coordinates are explicit). */
export function createPointerEvent(
  type: PointerEventType,
  init: SyntheticPointer = {},
): PointerEvent {
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: 1,
    button: 0,
    isPrimary: true,
    pointerType: 'mouse',
    ...init,
  });
}

/** Dispatches a pointer event on `target` and returns it. */
export function firePointer(
  type: PointerEventType,
  target: EventTarget,
  init: SyntheticPointer = {},
): PointerEvent {
  const event = createPointerEvent(type, init);
  target.dispatchEvent(event);
  return event;
}

/** Makes `getBoundingClientRect()` of one element return a fixed rectangle. */
export function stubBoundingRect(
  element: Element,
  rect: { left: number; top: number; width: number; height: number },
): void {
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(rect.left, rect.top, rect.width, rect.height),
  );
}
