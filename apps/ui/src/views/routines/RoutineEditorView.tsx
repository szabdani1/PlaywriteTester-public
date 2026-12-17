// Recording and editing a flow: the live browser, the recorder, the steps,
// its variables (accounts' and its own) and its variants.
import type { FlowConfig, RecordedCalls, StepRequest, Variant, FlowStep, RecorderPrompt, RecorderState, ResolvedDevice, RoutineInfo, RoutineInput, SessionInfo } from '@pwt/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ArrowLeft, ArrowRight, CircleDot, CircleSlash, CircleX, Flag, Link2, LoaderCircle, Pause, Play, RotateCw, Save, Target, Undo2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useArchive } from '../../components/Archive.tsx';
import { DeviceScreen } from '../../components/DeviceScreen.tsx';
import { PromptPopover } from '../../components/RecorderPrompt.tsx';
import { TesterRunDialog } from '../../components/TesterRun.tsx';
import { Badge, Button, Callout, cx, EmptyState } from '../../components/ui.tsx';
import { api } from '../../lib/api.ts';
import { slugify } from '../../lib/format.ts';
import { loadPref, savePref } from '../../lib/prefs.ts';
import { useAction, useEnvState, useSessions, useWorkspace } from '../../lib/queries.ts';
import { StepsPanel } from './StepsPanel.tsx';

/** The editor's browser is found by this label, so it is reused from any tab. */
const editorLabel = (flowKey: string) => `editor:${flowKey}`;

const DEVICE_KEY = 'pwt.editor.device';

/**
 * Record a routine by using the app: every click, input and choice in the live
 * browser becomes a step. Steps can be edited, checked with a replay, and saved
 * as a flow (workspace/flows/<id>.yaml) that runs like any other routine.
 */
export function RoutineEditorView() {
  const { flowId } = useParams();
  const flowKey = flowId ?? 'new';
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: ws } = useWorkspace();
  const { data: env } = useEnvState();
  const { data: sessions } = useSessions();
  const { data: saved, error: flowError } = useQuery({
    queryKey: ['flow', flowId],
    queryFn: () => api.flow(flowId!),
    enabled: !!flowId,
    staleTime: Infinity,
  });

  const [name, setName] = useState('');
  const [id, setId] = useState('');
  const [idTouched, setIdTouched] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string>();
  const [running, setRunning] = useState<RoutineInfo>();
  const [savedSteps, setSavedSteps] = useState<string>('[]');
  /** Its variables (text it types or checks, by name). */
  const [inputs, setInputs] = useState<RoutineInput[]>([]);
  /** Its variants: some requests answered otherwise, each with what the page must show then. */
  const [variants, setVariants] = useState<Variant[]>([]);

  const envEntry = ws?.environments.find((e) => e.id === env?.envId)?.entryUrl;
  const session = sessions?.find((s) => s.id === sessionId);

  // Load the saved flow.
  useEffect(() => {
    if (!saved) return;
    setName(saved.name);
    setId(saved.id);
    setIdTouched(true);
    setSavedSteps(JSON.stringify(saved.steps));
    setInputs(saved.inputs ?? []);
    setVariants(saved.variants ?? []);
  }, [saved]);

  // Find or open the live browser this editor records in. It survives leaving
  // the page, so coming back keeps the unsaved recording.
  useEffect(() => {
    if (!ws || !sessions || sessionId || starting || (flowId && !saved) || env?.status !== 'running') return;
    const existing = sessions.find((s) => s.label === editorLabel(flowKey));
    if (existing) {
      setSessionId(existing.id);
      return;
    }
    const deviceId =
      ws.devices.find((d) => d.id === loadPref(DEVICE_KEY))?.id ??
      // A mid-size desktop by default: easier to see in the editor than a 1920px one.
      ws.devices.find((d) => d.category === 'desktop' && d.viewport.width <= 1440)?.id ??
      ws.devices.find((d) => d.category === 'desktop')?.id ??
      ws.devices[0]?.id;
    if (!deviceId) return;
    setStarting(true);
    const firstGoto = saved?.steps.find((s): s is Extract<FlowStep, { action: 'goto' }> => s.action === 'goto');
    const url = firstGoto && envEntry ? new URL(firstGoto.url, envEntry).href : envEntry;
    setStartError(undefined);
    api
      .createSession(deviceId, url, editorLabel(flowKey))
      .then(async (s) => {
        await api.startRecording(s.id, saved?.steps.length ? saved.steps : undefined);
        await qc.invalidateQueries({ queryKey: ['sessions'] });
        setSessionId(s.id);
      })
      .catch((err) => setStartError((err as Error).message))
      .finally(() => setStarting(false));
  }, [ws, sessions, sessionId, starting, flowId, flowKey, saved, env?.status, envEntry, qc]);

  const { data: recorder } = useQuery({
    queryKey: ['recorder', sessionId],
    queryFn: () => api.recorder(sessionId!),
    enabled: !!sessionId,
  });
  const { data: prompt } = useQuery<RecorderPrompt | null>({
    queryKey: ['recorderPrompt', sessionId],
    queryFn: () => null,
    enabled: !!sessionId,
    staleTime: Infinity,
  });

  // A session that survived a daemon restart has no recorder running: start it again.
  useEffect(() => {
    if (sessionId && recorder && !recorder.active) void api.startRecording(sessionId, recorder.steps.length ? recorder.steps : saved?.steps);
  }, [sessionId, recorder, saved]);

  // The variant being shown: its checks, as recorded in the browser, are the variant's.
  const shown = recorder?.variant;
  useEffect(() => {
    if (!shown) return;
    setVariants((list) => (list.some((v) => v.id === shown.id && JSON.stringify(v.expect) !== JSON.stringify(shown.steps)) ? list.map((v) => (v.id === shown.id ? { ...v, expect: shown.steps } : v)) : list));
  }, [shown]);

  // What each request sent and got: as saved next to the routine, and as seen in this browser now.
  const { data: savedCalls } = useQuery<RecordedCalls>({ queryKey: ['flowCalls', flowId], queryFn: () => api.flowCalls(flowId!), enabled: !!flowId, staleTime: Infinity });
  const liveCalls = useMemo(() => {
    const out: Record<string, StepRequest> = {};
    for (const list of Object.values(recorder?.requests ?? {})) for (const r of list) out[r.key] = r;
    return out;
  }, [recorder?.requests]);
  const calls = useMemo(() => ({ ...savedCalls, ...liveCalls }), [savedCalls, liveCalls]);

  const steps = recorder?.steps ?? [];
  const partsChanged = JSON.stringify(inputs) !== JSON.stringify(saved?.inputs ?? []) || JSON.stringify(variants) !== JSON.stringify(saved?.variants ?? []);
  const dirty = JSON.stringify(steps) !== savedSteps || (!!sessionId && partsChanged);
  const slug = idTouched ? id : slugify(name);

  const save = useAction(
    async () => {
      // What the editor doesn't show stays (its sizes and input).
      const kept: Partial<FlowConfig> = saved ? { ...saved } : {};
      delete kept.inputs;
      delete kept.variants;
      const flow: FlowConfig = {
        ...kept,
        id: slug,
        name: name.trim(),
        ...(inputs.length ? { inputs } : {}),
        ...(variants.length ? { variants } : {}),
        steps,
      };
      if (!flow.name) throw new Error('Give the routine a name first.');
      if (!/^[a-z0-9][a-z0-9._-]*$/.test(flow.id)) throw new Error('The id may only contain lowercase letters, digits, ".", "_" and "-".');
      if (!flowId && ws?.routines.some((r) => r.flowId === flow.id)) throw new Error(`A routine with the id "${flow.id}" already exists.`);
      const result = await api.saveFlow(flow, liveCalls);
      void qc.invalidateQueries({ queryKey: ['flowCalls', result.id] });
      setSavedSteps(JSON.stringify(result.steps));
      qc.setQueryData(['flow', result.id], result);
      return result;
    },
    { success: 'Routine saved' },
  );

  const afterSave = (flow: FlowConfig) => {
    if (flowId) return;
    // The new routine now has an id: its browser keeps recording, now labelled with that id.
    if (sessionId) void api.setSessionLabel(sessionId, editorLabel(flow.id)).catch(() => {});
    navigate(`/routines/flow/${flow.id}`, { replace: true });
  };

  const archive = useArchive(api.archiveRoutine);
  const archiveFlow = () =>
    archive.mutate([`flow/${flowId}`], {
      onSuccess: async () => {
        if (sessionId) await api.closeSession(sessionId).catch(() => {});
        navigate('/routines');
      },
    });

  const discard = async () => {
    if (sessionId) await api.closeSession(sessionId).catch(() => {});
    navigate('/routines');
  };

  if (flowError) {
    return (
      <div className="page">
        <Callout tone="err" icon={CircleX}>
          {(flowError as Error).message}
        </Callout>
      </div>
    );
  }
  if (!ws) return null;

  const routine = ws.routines.find((r) => r.flowId === (flowId ?? slug));

  return (
    <div className="page page--wide page--fill editor-page">
      <header className="path-head">
        <Link to="/routines" className="path-head__back" title="Back to routines">
          <ArrowLeft size={16} />
        </Link>
        <input
          className="input editor-name"
          placeholder="Name this routine, e.g. Buy a mug"
          value={name}
          onChange={(e) => setName(e.target.value)}
          aria-label="Routine name"
        />
        <label className="editor-id" title="File name in workspace/flows">
          <span className="faint">id</span>
          <input
            className="input input--sm mono"
            value={slug}
            disabled={!!flowId}
            onChange={(e) => {
              setIdTouched(true);
              setId(e.target.value);
            }}
          />
        </label>
        {dirty ? <Badge tone="warn">Unsaved</Badge> : flowId ? <Badge tone="ok">Saved</Badge> : null}
        <div className="grow" />
        {flowId && (
          <Button
            variant="ghost"
            size="sm"
            icon={Archive}
            onClick={archiveFlow}
            loading={archive.isPending}
            disabled={dirty}
            title={dirty ? 'Save or discard your changes first' : 'Hide this routine without deleting it; restore it from Routines → Archived'}
          >
            Archive
          </Button>
        )}
        {dirty && (
          <Button variant="ghost" size="sm" icon={Undo2} onClick={discard} title="Close the browser and drop unsaved steps">
            Discard
          </Button>
        )}
        <Button
          variant="primary"
          icon={Save}
          onClick={() => save.mutate([], { onSuccess: afterSave })}
          loading={save.isPending}
          disabled={!sessionId || steps.length === 0}
        >
          Save
        </Button>
        <Button icon={Play} disabled={!routine || dirty} onClick={() => routine && setRunning(routine)} title={dirty ? 'Save first' : 'Run it'}>
          Run…
        </Button>
      </header>

      {env?.status !== 'running' ? (
        <Callout tone="warn" icon={CircleSlash}>
          Pick a site first (top left): the routine is recorded on it.
        </Callout>
      ) : startError ? (
        <Callout tone="err" icon={CircleX}>
          {startError}
        </Callout>
      ) : !session || !recorder ? (
        <EmptyState icon={LoaderCircle} title="Opening the browser…" />
      ) : (
        <div className="editor">
          <section className="editor__live panel">
            <RecorderToolbar session={session} recorder={recorder} inputs={inputs} devices={ws.devices} />
            <DeviceScreen
              streamKey={session.id}
              device={session.device}
              interactive
              overlay={(scale) => prompt && <PromptPopover sessionId={session.id} prompt={prompt} scale={scale} accounts={ws.accounts} inputs={inputs} />}
            />
          </section>
          <StepsPanel sessionId={session.id} recorder={recorder} accounts={ws.accounts} inputs={inputs} onInputs={setInputs} variants={variants} onVariants={setVariants} calls={calls} />
        </div>
      )}

      {running && <TesterRunDialog routine={running} ws={ws} onClose={() => setRunning(undefined)} />}
    </div>
  );
}

// ── toolbar over the live browser ─────────────────────────────────────────

function RecorderToolbar({ session, recorder, inputs, devices }: { session: SessionInfo; recorder: RecorderState; inputs: RoutineInput[]; devices: ResolvedDevice[] }) {
  const [url, setUrl] = useState(session.url);
  const [editing, setEditing] = useState(false);
  const mode = useAction(api.setRecorderMode);
  const checkpoint = useAction(api.addCheckpoint);
  const urlCheck = useAction(api.addUrlCheck);
  const replay = useAction(api.replay);
  const go = useAction(api.navigate);
  const history = useAction(api.history);
  const setDevice = useAction(api.setDevice);

  useEffect(() => {
    if (!editing) setUrl(session.url);
  }, [session.url, editing]);

  const replaying = !!recorder.replay?.running;
  const recording = recorder.mode === 'record';
  const asserting = recorder.mode === 'assert';
  const nextCheckpoint = `Checkpoint ${recorder.steps.filter((s) => s.action === 'checkpoint').length + 1}`;

  return (
    <>
      <div className="editor__bar">
        <button
          className={cx('rec-toggle', recording && 'rec-toggle--on')}
          onClick={() => mode.mutate([session.id, recording ? 'paused' : 'record'])}
          disabled={replaying}
          title={recording ? 'Pause: use the app without recording' : 'Record what you do in the browser'}
        >
          {recording ? <CircleDot size={14} /> : <Pause size={14} />}
          {recording ? 'Recording' : asserting ? 'Picking a check' : 'Paused'}
        </button>
        <Button
          size="sm"
          variant={asserting ? 'primary' : 'secondary'}
          icon={Target}
          onClick={() => mode.mutate([session.id, asserting ? 'record' : 'assert'])}
          disabled={replaying}
          title="Add a check: click an element in the browser"
        >
          Check element
        </Button>
        <Button size="sm" icon={Link2} onClick={() => urlCheck.mutate([session.id])} disabled={replaying} title="Add a check that the URL is the current one">
          Check URL
        </Button>
        <Button size="sm" icon={Flag} onClick={() => checkpoint.mutate([session.id, nextCheckpoint])} disabled={replaying} title="Start a named section (a step in Path)">
          Checkpoint
        </Button>
        <div className="grow" />
        <Button
          size="sm"
          icon={replaying ? LoaderCircle : RotateCw}
          onClick={() => replay.mutate([session.id, inputs])}
          disabled={replaying || recorder.steps.length === 0 || !!recorder.variant}
          title={recorder.variant ? 'Done with the variant first' : 'Play the recorded steps from the start in this browser'}
        >
          {replaying ? 'Replaying…' : 'Replay'}
        </Button>
      </div>
      <div className="editor__bar editor__bar--nav">
        <Button variant="ghost" size="sm" icon={ArrowLeft} title="Back" onClick={() => history.mutate([session.id, 'back'])} />
        <Button variant="ghost" size="sm" icon={ArrowRight} title="Forward" onClick={() => history.mutate([session.id, 'forward'])} />
        <Button variant="ghost" size="sm" icon={RotateCw} title="Reload" onClick={() => history.mutate([session.id, 'reload'])} />
        <form
          className="urlbar"
          onSubmit={(e) => {
            e.preventDefault();
            (document.activeElement as HTMLElement | null)?.blur();
            setEditing(false);
            go.mutate([session.id, url]);
          }}
        >
          <input
            className="input input--sm"
            value={url}
            onFocus={(e) => {
              setEditing(true);
              e.currentTarget.select();
            }}
            onBlur={() => setEditing(false)}
            onChange={(e) => setUrl(e.target.value)}
            spellCheck={false}
          />
        </form>
        <select
          className="select select--sm"
          value={session.device.id}
          onChange={(e) => {
            savePref(DEVICE_KEY, e.target.value);
            setDevice.mutate([session.id, e.target.value]);
          }}
          title="Record on this device"
        >
          {devices.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name} — {d.viewport.width}×{d.viewport.height}
            </option>
          ))}
        </select>
      </div>
      {asserting && <div className="editor__hint">Click the element you want to check. Click “Check element” again to go back to recording.</div>}
    </>
  );
}

// ── the recorded steps ────────────────────────────────────────────────────
