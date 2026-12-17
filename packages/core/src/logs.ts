// Logging: every line to the console and the UI, scoped by source.
import type { LogEntry, LogLevel } from '@pwt/shared';
import type { EventBus } from './events.ts';

const MAX_ENTRIES = 5000;

/** Ring buffer of log lines from the daemon, services and browsers. */
export class LogHub {
  private entries: LogEntry[] = [];
  private nextId = 1;
  private redact: ((text: string) => string) | undefined;
  private redacting = false;

  constructor(private bus: EventBus) {}

  /** Every line goes through this before it's kept, shown or printed (secret values out). */
  redactWith(redact: (text: string) => string) {
    this.redact = redact;
  }

  write(source: string, level: LogLevel, raw: string): void {
    // A line the redaction itself logs is written as it is (it never holds a value).
    let text = raw;
    if (this.redact && !this.redacting) {
      this.redacting = true;
      try {
        text = this.redact(raw);
      } finally {
        this.redacting = false;
      }
    }
    const entry: LogEntry = { id: this.nextId++, ts: Date.now(), source, level, text };
    this.entries.push(entry);
    if (this.entries.length > MAX_ENTRIES) this.entries.splice(0, this.entries.length - MAX_ENTRIES);
    this.bus.emit({ type: 'log', entry });
    if (source === 'core' || level === 'error') {
      console.log(`[${source}] ${level !== 'info' ? level.toUpperCase() + ' ' : ''}${text}`);
    }
  }

  /** Feed a chunk of process output; splits it into lines. */
  pipe(source: string, level: LogLevel): (chunk: Buffer | string) => void {
    let carry = '';
    return (chunk) => {
      const lines = (carry + chunk.toString()).split(/\r?\n/);
      carry = lines.pop() ?? '';
      for (const line of lines) if (line.trim()) this.write(source, level, line);
    };
  }

  scoped(source: string) {
    return {
      debug: (text: string) => this.write(source, 'debug', text),
      info: (text: string) => this.write(source, 'info', text),
      warn: (text: string) => this.write(source, 'warn', text),
      error: (text: string) => this.write(source, 'error', text),
    };
  }

  recent(limit = 1000): LogEntry[] {
    return this.entries.slice(-limit);
  }

  clear(): void {
    this.entries = [];
  }
}

export type Logger = ReturnType<LogHub['scoped']>;
