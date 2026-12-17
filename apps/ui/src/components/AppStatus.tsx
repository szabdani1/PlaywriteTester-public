// The app's own life: an update waiting for a restart, restarting, quit, or the
// daemon gone without a word (crashed, or its process was ended).
import { Power, RefreshCw } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { api } from '../lib/api.ts';
import { useConnection, useStopping } from '../lib/events.tsx';
import { useAction, useAppInfo } from '../lib/queries.ts';
import { ConfirmDialog } from './Modal.tsx';

/** Offline this long without a goodbye: say the app isn't running. */
const GONE_AFTER_MS = 6000;

export function AppStatus() {
  const stopping = useStopping();
  const connection = useConnection();
  const open = connection === 'open';
  const [gone, setGone] = useState(false);
  // Counted from losing the connection, not from each reconnect attempt.
  useEffect(() => {
    if (open) {
      setGone(false);
      return;
    }
    const timer = window.setTimeout(() => setGone(true), GONE_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [open]);

  if (stopping?.restart) {
    return (
      <Screen icon={RefreshCw} spin title="Restarting PlaywriteTester…">
        It comes back with the new version in a few seconds, and this window reloads by itself.
      </Screen>
    );
  }
  if (stopping) {
    return (
      <Screen icon={Power} title="PlaywriteTester has quit">
        Everything it started is stopped. You can close this window.
      </Screen>
    );
  }
  if (gone && !open) {
    return (
      <Screen icon={Power} title="PlaywriteTester isn't running">
        It stopped unexpectedly, or its process was ended. Start it again with Start-PlaywriteTester (anything it left running is stopped then):
        this window reconnects by itself. Or close it.
      </Screen>
    );
  }
  return null;
}

function Screen({ icon: Icon, spin, title, children }: { icon: typeof Power; spin?: boolean; title: string; children: ReactNode }) {
  return (
    <div className="app-status" role="alertdialog" aria-label={title}>
      <div className="app-status__card panel">
        <Icon size={28} className={spin ? 'spin' : undefined} />
        <h2>{title}</h2>
        <p className="muted">{children}</p>
      </div>
    </div>
  );
}

/** "Update ready": the code on disk is newer than what runs. */
export function UpdatePill() {
  const { data: app } = useAppInfo();
  const restart = useAction(api.restartApp);
  const [asking, setAsking] = useState(false);
  if (!app?.outdated || import.meta.env.DEV) return null;
  if (!app.restartable) {
    return (
      <span className="update-pill" title="This PlaywriteTester was started from a terminal: stop it there (Ctrl+C) and start it again to use the new version.">
        <RefreshCw size={13} /> Update ready
      </span>
    );
  }
  return (
    <>
      <button className="update-pill" onClick={() => setAsking(true)} title="The code was updated since PlaywriteTester started">
        <RefreshCw size={13} /> Update ready · Restart
      </button>
      {asking && (
        <ConfirmDialog
          title="Restart PlaywriteTester?"
          confirm="Restart"
          icon={RefreshCw}
          busy={restart.isPending}
          onClose={() => setAsking(false)}
          onConfirm={() => restart.mutate([], { onSuccess: () => setAsking(false) })}
        >
          <p style={{ margin: 0 }}>
            It starts again with the new version. The environment, live browsers and anything running now stop; this window reloads by itself.
          </p>
        </ConfirmDialog>
      )}
    </>
  );
}

