// Live screens to the UI: frames out to every viewer, input back to the
// session.
import type { ScreenInput } from '@pwt/shared';
import type { WebSocket } from 'ws';

/** Above this many unsent bytes a viewer is too slow, so frames are dropped for it. */
const MAX_BUFFERED = 4 * 1024 * 1024;

interface Channel {
  viewers: Set<WebSocket>;
  lastFrame?: Buffer;
  /** Called when the number of viewers changes (e.g. to start/stop a screencast). */
  onViewers?: (count: number) => void;
  /** Set for interactive channels (live sessions); runs are view-only. */
  onInput?: (input: ScreenInput) => void;
}

/**
 * Fan-out of JPEG screen frames to any number of UI viewers, keyed by channel.
 * Live sessions and routine runs both publish here; the UI connects to /ws/screen/:key.
 */
export class ScreenHub {
  private channels = new Map<string, Channel>();

  open(key: string, opts: Pick<Channel, 'onViewers' | 'onInput'> = {}) {
    if (!this.channels.has(key)) this.channels.set(key, { viewers: new Set(), ...opts });
  }

  close(key: string) {
    const channel = this.channels.get(key);
    if (!channel) return;
    for (const ws of channel.viewers) ws.close();
    this.channels.delete(key);
  }

  publish(key: string, frame: Buffer) {
    const channel = this.channels.get(key);
    if (!channel) return;
    channel.lastFrame = frame;
    for (const ws of channel.viewers) {
      if (ws.readyState === ws.OPEN && ws.bufferedAmount < MAX_BUFFERED) ws.send(frame, { binary: true });
    }
  }

  attach(key: string, ws: WebSocket) {
    const channel = this.channels.get(key);
    if (!channel) {
      ws.close(4404, 'no such screen');
      return;
    }
    channel.viewers.add(ws);
    if (channel.lastFrame) ws.send(channel.lastFrame, { binary: true });
    channel.onViewers?.(channel.viewers.size);

    ws.on('message', (data, isBinary) => {
      if (isBinary || !channel.onInput) return;
      try {
        channel.onInput(JSON.parse(data.toString()) as ScreenInput);
      } catch {
        /* ignore malformed input */
      }
    });
    ws.on('close', () => {
      channel.viewers.delete(ws);
      channel.onViewers?.(channel.viewers.size);
    });
  }
}
