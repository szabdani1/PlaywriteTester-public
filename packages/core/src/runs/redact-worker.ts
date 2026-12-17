// Scrubs one finished run's trace of secret values on a worker thread, so the
// app's main thread stays free (with runs side by side, several traces finish
// at once). Gets the trace file and the texts to replace; answers with how
// many trace entries changed.
import { parentPort, workerData } from 'node:worker_threads';
import { redactWith } from '../secrets.ts';
import { redactTraceFile } from './redact.ts';

const { file, variants } = workerData as { file: string; variants: string[] };
parentPort!.postMessage(redactTraceFile(file, (text) => redactWith(text, variants)));
