// Playwright Test reporter that streams a run's progress to the PlaywriteTester
// daemon: tests, `test.step` checkpoints, results and artifact paths.
import type { RunReportEvent, TestStatus } from '@pwt/shared';
import type { Reporter, TestCase, TestResult, TestStep } from '@playwright/test/reporter';
import { daemonFetch } from './daemon.ts';

const ANSI = /\x1b\[[0-9;]*m/g;
const clean = (message?: string) => message?.replace(ANSI, '').trim();

export default class PwtReporter implements Reporter {
  private queue: Promise<void> = Promise.resolve();
  private stepIds = new WeakMap<TestStep, string>();
  private seq = 0;
  private url: string;

  constructor(options: { runId: string; daemon: string }) {
    this.url = `${options.daemon}/api/runs/${options.runId}/report`;
  }

  printsToStdio() {
    return false;
  }

  onTestBegin(test: TestCase) {
    this.send({ type: 'testBegin', device: deviceOf(test), testId: test.id, title: test.title });
  }

  onStepBegin(test: TestCase, _result: TestResult, step: TestStep) {
    if (step.category !== 'test.step') return;
    const stepId = `s${++this.seq}`;
    this.stepIds.set(step, stepId);
    let depth = 0;
    for (let p = step.parent; p; p = p.parent) if (p.category === 'test.step') depth++;
    this.send({ type: 'stepBegin', device: deviceOf(test), testId: test.id, stepId, title: step.title, depth });
  }

  onStepEnd(test: TestCase, _result: TestResult, step: TestStep) {
    const stepId = this.stepIds.get(step);
    if (!stepId) return;
    this.send({
      type: 'stepEnd',
      device: deviceOf(test),
      testId: test.id,
      stepId,
      durationMs: step.duration,
      error: clean(step.error?.message),
    });
  }

  onTestEnd(test: TestCase, result: TestResult) {
    this.send({
      type: 'testEnd',
      device: deviceOf(test),
      testId: test.id,
      status: result.status as TestStatus,
      durationMs: result.duration,
      error: clean(result.error?.message),
      attachments: result.attachments.flatMap((a) => (a.path ? [{ name: a.name, path: a.path }] : [])),
    });
  }

  async onEnd(result: { status: string }) {
    this.send({ type: 'end', status: result.status });
    await this.queue;
  }

  /** Events are posted strictly in order. */
  private send(event: RunReportEvent) {
    this.queue = this.queue.then(() =>
      daemonFetch(this.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(event),
      }).then(
        () => undefined,
        () => undefined,
      ),
    );
  }
}

function deviceOf(test: TestCase): string {
  return test.parent.project()?.name ?? 'default';
}
