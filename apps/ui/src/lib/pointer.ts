// Dragging: follow the pointer from a press until it's released (resizing a
// panel, panning a picture), wherever it goes on the page meanwhile.

/** Calls `move` on every pointer move until the pointer is released, then `end`. */
export function followPointer(move: (ev: PointerEvent) => void, end: () => void) {
  const up = () => {
    end();
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}
