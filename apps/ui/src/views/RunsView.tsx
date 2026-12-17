// One run: each size's result, steps, what the page did unasked, and screenshots.
import { readableError, type ProjectCheckout, type RunDevice, type RunInfo, type RunStep, type RunTest } from '@pwt/shared';
import { ArrowLeft, CircleCheck, CircleX, FileSearch, Footprints, LoaderCircle, Trash2, RotateCw, Square } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { DeviceScreen } from '../components/DeviceScreen.tsx';
import { FindingList } from '../components/Checks.tsx';
import { InputBadge, KeyboardList } from '../components/Keyboard.tsx';
import { ConfirmDialog } from '../components/Modal.tsx';
import { categoryIcon } from '../components/Sizes.tsx';
import { Badge, Button, Callout, PageHeader } from '../components/ui.tsx';
import { api } from '../lib/api.ts';
import { duration, relativeTime, runTone, testTone } from '../lib/format.ts';
import { useAction, useRun, useWorkspace } from '../lib/queries.ts';

/** What was tested: "demo-mail@main 1a2b3c4", a working copy's branch. */
function checkoutsText(checkouts: ProjectCheckout[]): string {
  return checkouts
    .map((c) => {
      const where = c.branch === '@working' ? (c.ref ?? 'working copy') : c.branch;
      return `${c.projectId}@${where}${c.commit ? ` ${c.commit.slice(0, 7)}` : ''}${c.dirty ? ' (+ uncommitted changes)' : ''}`;
    })
    .join(' · ');
}

export function RunDetailView() {
  const { id = '' } = useParams();
  const { data: run, error } = useRun(id);
  const { data: ws } = useWorkspace();
  const navigate = useNavigate();
  const cancel = useAction(api.cancelRun);
  const again = useAction(api.createRun);
  const remove = useAction(api.deleteRun, { success: 'Run deleted' });
  const [deleting, setDeleting] = useState(false);

  if (error) {
    return (
      <div className="page">
        <Callout tone="err" icon={CircleX}>
          {(error as Error).message}
        </Callout>
      </div>
    );
  }
  if (!run) return null;

  const tone = runTone(run.status);
  const env = ws?.environments.find((e) => e.id === run.envId);

  return (
    <div className="page page--wide">
      <div>
        {/* Back to the results it's part of, else to the routines. */}
        {run.checkRunId ? (
          <Link to={`/results/${run.checkRunId}`} className="back-link">
            <ArrowLeft size={14} /> Results
          </Link>
        ) : (
          <Link to="/routines" className="back-link">
            <ArrowLeft size={14} /> Routines
          </Link>
        )}
      </div>
      <PageHeader
        title={run.routineName}
        subtitle={
          <span className="run-meta">
            <Badge tone={tone.tone}>{tone.label}</Badge>
            <span>{env?.name ?? run.envId}</span>
            {run.checkouts.length > 0 && <span className="mono">{checkoutsText(run.checkouts)}</span>}
            {run.variant && <Badge tone="warn">Variant: {run.variant.name}</Badge>}
            <InputBadge input={run.input} />
            <span>{relativeTime(run.createdAt)}</span>
            {run.endedAt && <span>{duration(run.endedAt - run.createdAt)}</span>}
          </span>
        }
        actions={
          run.status === 'running' ? (
            <Button variant="danger" icon={Square} onClick={() => cancel.mutate([run.id])} loading={cancel.isPending}>
              Cancel
            </Button>
          ) : (
            <>
            <Button
              variant="ghost"
              icon={Trash2}
              onClick={() => setDeleting(true)}
              title="Delete this run and its files"
            >
              Delete
            </Button>
            <Button
              icon={RotateCw}
              loading={again.isPending}
              onClick={() =>
                again.mutate(
                  [
                    {
                      routineId: run.routineId,
                      deviceIds: run.devices.map((d) => d.device.id),
                      reset: true,
                      slowMo: run.slowMo,
                      ...(run.input ? { input: run.input } : {}),
                      ...(run.variant ? { variant: run.variant.id } : {}),
                      ...(run.inputs ? { inputs: run.inputs } : {}),
                    },
                  ],
                  { onSuccess: (next) => navigate(`/runs/${next.id}`) },
                )
              }
            >
              Run again
            </Button>
            </>
          )
        }
      />
      {run.error && (
        <Callout tone="err" icon={CircleX}>
          {run.error}
        </Callout>
      )}
      <div className="run-grid">
        {run.devices.map((d) => (
          <DeviceResult key={d.device.id} run={run} device={d} />
        ))}
      </div>
      {deleting && (
        <ConfirmDialog
          title="Delete this run?"
          confirm="Delete"
          icon={Trash2}
          danger
          busy={remove.isPending}
          onClose={() => setDeleting(false)}
          onConfirm={() => remove.mutate([run.id], { onSuccess: () => navigate(run.checkRunId ? `/results/${run.checkRunId}` : '/routines') })}
        >
          <p style={{ margin: 0 }}>
            “{run.routineName}” ({run.id}) and its trace, screenshots and Path will be deleted. This can’t be undone.
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}

function DeviceResult({ run, device }: { run: RunInfo; device: RunDevice }) {
  const tone = testTone(device.status);
  const Icon = categoryIcon[device.device.category];
  const finished = run.status !== 'running';
  const screenshot = device.tests.findLast((t) => t.screenshot)?.screenshot;
  const total = device.tests.reduce((sum, t) => sum + (t.durationMs ?? 0), 0);

  return (
    <section className="panel run-device">
      <header className="panel__head">
        <Icon size={16} className="faint" />
        <div className="grow">
          <div className="panel__title">{device.device.name}</div>
        </div>
        {total > 0 && <span className="faint" style={{ fontSize: 'var(--text-sm)' }}>{duration(total)}</span>}
        <Badge tone={tone.tone}>
          {tone.pulse && <LoaderCircle size={11} className="spin" />}
          {tone.label}
        </Badge>
      </header>
      <div className="run-device__body">
        <div className="run-device__screen">
          {finished && screenshot && !device.tests.some((t) => t.trace) ? (
            <DeviceScreen device={device.device} imageUrl={api.runFileUrl(run.id, screenshot)} />
          ) : finished && screenshot ? (
            <Link
              to={`/runs/${run.id}/path/${device.device.id}`}
              className="run-device__shot-link"
              title="See the path: every click as a screenshot"
            >
              <DeviceScreen device={device.device} imageUrl={api.runFileUrl(run.id, screenshot)} />
            </Link>
          ) : (
            <DeviceScreen device={device.device} streamKey={device.streamKey} />
          )}
        </div>
        <div className="run-device__tests">
          {device.tests.length === 0 && (
            <p className="faint" style={{ padding: 14 }}>
              {finished ? 'No tests ran on this size.' : 'Waiting for the browser…'}
            </p>
          )}
          {device.tests.map((t, i) => (
            <TestResult
              key={t.id}
              test={t}
              showTitle={device.tests.length > 1}
              pathHref={t.trace ? `/runs/${run.id}/path/${device.device.id}?test=${i}` : undefined}
              traceHref={t.trace ? `/runs/${run.id}/path/${device.device.id}?test=${i}&view=trace` : undefined}
            />
          ))}
        </div>
      </div>
      {device.tests.some((t) => t.a11y?.some((s) => s.picture)) && <DeviceScreens run={run} tests={device.tests} />}
    </section>
  );
}

function TestResult({
  test,
  showTitle,
  pathHref,
  traceHref,
}: {
  test: RunTest;
  showTitle: boolean;
  pathHref?: string;
  traceHref?: string;
}) {
  return (
    <div className="test-result">
      {(showTitle || traceHref || pathHref) && (
        <div className="test-result__head">
          <span className="grow truncate">{showTitle ? test.title : `${test.steps.length} step${test.steps.length === 1 ? '' : 's'}`}</span>
          {pathHref && (
            <Link to={pathHref} className="btn btn--sm btn--secondary" title="Every click and input as screenshots">
              <Footprints size={13} /> Path
            </Link>
          )}
          {traceHref && (
            <Link to={traceHref} className="btn btn--sm btn--ghost" title="Playwright's trace viewer: exact DOM snapshots, network, console">
              <FileSearch size={13} /> Trace
            </Link>
          )}
        </div>
      )}
      <ol className="steps">
        {test.steps.map((s) => (
          <Step key={s.id} step={s} />
        ))}
      </ol>
      {test.error && <pre className="test-error">{readableError(test.error)}</pre>}
      {test.keyboard && <KeyboardList actions={test.keyboard} failed={test.status === 'failed'} />}
      {test.invariants && <FindingList findings={test.invariants} />}
    </div>
  );
}

function Step({ step }: { step: RunStep }) {
  return (
    <li className={`step step--${step.status}`} style={{ paddingLeft: 12 + step.depth * 16 }}>
      {step.status === 'passed' ? (
        <CircleCheck size={15} className="step__icon" />
      ) : step.status === 'failed' ? (
        <CircleX size={15} className="step__icon" />
      ) : (
        <LoaderCircle size={15} className="step__icon spin" />
      )}
      <span className="grow">{step.title}</span>
      <span className="step__time">{duration(step.durationMs)}</span>
    </li>
  );
}


/** An Android run: the whole device screen at each checkpoint and each time something was typed (the keyboard open), with what broke there. */
function DeviceScreens({ run, tests }: { run: RunInfo; tests: RunTest[] }) {
  const screens = tests.flatMap((t) => t.a11y ?? []).filter((s) => s.picture);
  return (
    <div className="run-screens">
      <div className="run-screens__title">The device's screen, as it was</div>
      <div className="android-issue__places">
        {screens.map((s, i) => (
          <figure key={i} className="android-place">
            <a className="android-place__shot" href={api.runFileUrl(run.id, s.picture!)} target="_blank" rel="noreferrer" title="Open the picture">
              <img src={api.runFileUrl(run.id, s.picture!)} alt="" loading="lazy" />
            </a>
            <figcaption>
              <div className="truncate">{s.typing ?? s.checkpoint}</div>
              {(s.layout?.length ?? 0) > 0 && <div className="tone-text-warn truncate" title={s.layout!.map((f) => f.help).join('\n')}>{s.layout!.length} layout note{s.layout!.length === 1 ? '' : 's'}</div>}
            </figcaption>
          </figure>
        ))}
      </div>
    </div>
  );
}
