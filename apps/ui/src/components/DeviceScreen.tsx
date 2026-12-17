// A live browser's screen: the streamed frames, with mouse, keyboard and touch
// sent back.
import type { ResolvedDevice, ScreenInput } from '@pwt/shared';
import { LoaderCircle, MonitorOff } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { wsUrl } from '../lib/api.ts';
import { cx } from './ui.tsx';

const IGNORED_KEYS = new Set(['Dead', 'Unidentified', 'Process']);

interface Props {
  device: ResolvedDevice;
  /** Live screen channel (/ws/screen/:key). */
  streamKey?: string;
  /** Show a still image instead of the live stream (e.g. a run's final screenshot). */
  imageUrl?: string;
  /** Forward mouse/keyboard to the device (live sessions). Run views are read-only. */
  interactive?: boolean;
  /** Rendered over the live screen; gets the current scale (screen px per viewport px). */
  overlay?: (scale: number) => ReactNode;
  /** Instead of input: a press picks the point (Android's Inspect). */
  onPick?: (point: { x: number; y: number }) => void;
  /** What's happening before the first picture, e.g. "Starting the emulator… 23 s". */
  status?: string;
}

/**
 * A device's screen inside a device frame, scaled to fit. Shows either a live
 * stream (JPEG frames over a WebSocket) or a still image. When interactive,
 * mouse, wheel and keyboard input are forwarded in viewport coordinates.
 */
export function DeviceScreen({ device, streamKey, imageUrl, interactive = false, overlay, onPick, status }: Props) {
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const [hasFrame, setHasFrame] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [focused, setFocused] = useState(false);
  const [scale, setScale] = useState(1);
  const { width: vw, height: vh } = device.viewport;

  // Fit the viewport into the stage (never upscale).
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const pad = device.category === 'desktop' ? 48 : 80;
    const fit = () => {
      const s = Math.min((stage.clientWidth - pad) / vw, (stage.clientHeight - pad) / vh, 1);
      setScale(Math.max(s, 0.1));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(stage);
    return () => ro.disconnect();
  }, [vw, vh, device.category]);

  // Frame stream. Only the newest frame is drawn; older ones are dropped while decoding.
  useEffect(() => {
    if (imageUrl || !streamKey) return;
    let disposed = false;
    let retry: number | undefined;
    let pending: Blob | null = null;
    let drawing = false;
    setHasFrame(false);
    setUnavailable(false);

    const draw = async () => {
      drawing = true;
      while (pending && !disposed) {
        const blob = pending;
        pending = null;
        try {
          const bitmap = await createImageBitmap(blob);
          const canvas = canvasRef.current;
          if (canvas) {
            if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
              canvas.width = bitmap.width;
              canvas.height = bitmap.height;
            }
            canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
            setHasFrame(true);
          }
          bitmap.close();
        } catch {
          /* corrupt frame */
        }
      }
      drawing = false;
    };

    const connect = () => {
      const ws = new WebSocket(wsUrl(`/ws/screen/${streamKey}`));
      ws.binaryType = 'blob';
      ws.onmessage = (ev) => {
        if (!(ev.data instanceof Blob)) return;
        pending = ev.data;
        if (!drawing) void draw();
      };
      ws.onclose = (ev) => {
        if (disposed) return;
        if (ev.code === 4404) setUnavailable(true);
        else retry = window.setTimeout(connect, 1000);
      };
      wsRef.current = ws;
    };
    connect();

    return () => {
      disposed = true;
      clearTimeout(retry);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [streamKey, imageUrl]);

  const send = (msg: ScreenInput) => {
    const ws = wsRef.current;
    if (interactive && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  };

  const toViewport = (e: { clientX: number; clientY: number }) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return {
      x: Math.round(((e.clientX - rect.left) / rect.width) * vw),
      y: Math.round(((e.clientY - rect.top) / rect.height) * vh),
    };
  };

  // Wheel needs a non-passive listener to stop the page from scrolling.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !interactive) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? vh : 1;
      send({ type: 'wheel', ...toViewport(e), deltaX: e.deltaX * unit, deltaY: e.deltaY * unit });
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  });

  const moveFrame = useRef(0);
  const buttons = ['left', 'middle', 'right'] as const;
  const size = { width: vw * scale, height: vh * scale };

  const inputHandlers = interactive
    ? {
        tabIndex: 0,
        onFocus: () => {
          // A leftover text selection (e.g. in the URL bar) would receive IME/inserted text.
          window.getSelection()?.removeAllRanges();
          setFocused(true);
        },
        onBlur: () => setFocused(false),
        onContextMenu: (e: MouseEvent) => e.preventDefault(),
        onPointerDown: (e: PointerEvent<HTMLCanvasElement>) => {
          e.currentTarget.focus();
          if (onPick) return onPick(toViewport(e));
          e.currentTarget.setPointerCapture(e.pointerId);
          send({ type: 'mouse', action: 'down', ...toViewport(e), button: buttons[e.button] ?? 'left' });
        },
        onPointerUp: (e: PointerEvent) => {
          if (!onPick) send({ type: 'mouse', action: 'up', ...toViewport(e), button: buttons[e.button] ?? 'left' });
        },
        onPointerMove: (e: PointerEvent) => {
          if (moveFrame.current) return;
          const pos = toViewport(e);
          moveFrame.current = requestAnimationFrame(() => {
            moveFrame.current = 0;
            send({ type: 'mouse', action: 'move', ...pos });
          });
        },
        onKeyDown: (e: KeyboardEvent) => {
          e.preventDefault();
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
            void navigator.clipboard.readText().then((text) => text && send({ type: 'text', text }));
            return;
          }
          if (!IGNORED_KEYS.has(e.key)) send({ type: 'key', action: 'down', key: e.key });
        },
        onKeyUp: (e: KeyboardEvent) => {
          e.preventDefault();
          if (!IGNORED_KEYS.has(e.key)) send({ type: 'key', action: 'up', key: e.key });
        },
      }
    : {};

  return (
    <div ref={stageRef} className="stage">
      <div className={cx('device', `device--${device.category}`, focused && 'device--focused')}>
        {imageUrl ? (
          <img className="device__screen" src={imageUrl} alt={`${device.name} screenshot`} style={size} />
        ) : (
          <div className="device__screen-wrap" style={size}>
            <canvas
              ref={canvasRef}
              className={cx('device__screen', !interactive && 'device__screen--readonly')}
              style={size}
              {...inputHandlers}
            />
            {/* Overlays (e.g. recorder popups) positioned in viewport coordinates × scale. */}
            {overlay?.(scale)}
          </div>
        )}
        {!imageUrl && !hasFrame && (
          <div className="device__loading">
            <div className="device__loading-inner">
              {unavailable ? <MonitorOff size={20} /> : <LoaderCircle size={20} className="spin" />}
              {status && !unavailable && <span className="device__status">{status}</span>}
            </div>
          </div>
        )}
      </div>
      <div className="stage__caption">
        {device.name} · {device.category === 'desktop' ? 'browser' : 'simulated in a browser'} · {vw}×{vh} @{device.deviceScaleFactor}x
        {scale < 1 && ` · ${Math.round(scale * 100)}%`}
        {focused && <span className="stage__kbd">keyboard captured</span>}
      </div>
    </div>
  );
}
