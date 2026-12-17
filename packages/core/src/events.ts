// The event bus: services say what changed; the API forwards it to the UI.
import type { ServerEvent } from '@pwt/shared';

type Listener = (event: ServerEvent) => void;

/** In-process pub/sub. Everything that clients should see live goes through here. */
export class EventBus {
  private listeners = new Set<Listener>();

  emit(event: ServerEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (err) {
        console.error('[events] listener failed', err);
      }
    }
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
