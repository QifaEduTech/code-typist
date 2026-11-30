import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';

/** No source or raw physical keys in the automatic journal. */
export class DiagnosticLog {
  private readonly session = randomUUID();
  private sequence = 0;
  private queued = 0;
  private dropped = 0;
  private queue: Promise<void> = Promise.resolve();
  private closed = false;
  failure?: string;

  constructor(readonly folder: string, private readonly limit = 2 * 1024 * 1024) {}

  event(event: string, details: Record<string, unknown> = {}): void {
    if (this.closed) return;
    const header = { time: new Date().toISOString(), session: this.session, sequence: ++this.sequence, event };
    let line = JSON.stringify({ ...header, ...details });
    if (line.length > 32768) line = JSON.stringify({ ...header, detailsOmitted: true });
    if (this.queued >= 1024) { this.dropped++; return; }
    this.queued++;
    this.queue = this.queue.then(async () => {
      if (this.dropped) {
        const count = this.dropped;
        this.dropped = 0;
        await this.append(JSON.stringify({ event: 'log.dropped', count }) + '\n');
      }
      await this.append(line + '\n');
    }).catch(error => { this.failure = String(error); }).finally(() => { this.queued--; });
  }

  error(event: string, error: unknown): void {
    this.event(event, { exception: error instanceof Error ? error.stack ?? error.message : String(error) });
  }

  private async append(line: string): Promise<void> {
    await fs.mkdir(this.folder, { recursive: true });
    const file = path.join(this.folder, 'events.jsonl');
    const size = await fs.stat(file).then(s => s.size, error => {
      if (error.code === 'ENOENT') return 0;
      throw error;
    });
    if (size + Buffer.byteLength(line) > this.limit) {
      await fs.rm(path.join(this.folder, 'events.3.jsonl'), { force: true });
      for (let i = 2; i >= 0; i--) {
        const old = path.join(this.folder, i ? `events.${i}.jsonl` : 'events.jsonl');
        try { await fs.rename(old, path.join(this.folder, `events.${i + 1}.jsonl`)); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      }
    }
    await fs.appendFile(file, line, 'utf8');
  }

  export(destination: string, entries: Record<string, unknown>): Promise<void> {
    const task = this.queue.then(async () => {
      const logs: Record<string, string> = {};
      for (let i = 0; i <= 3; i++) {
        const name = i ? `events.${i}.jsonl` : 'events.jsonl';
        try { logs[name] = await fs.readFile(path.join(this.folder, name), 'utf8'); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      }
      const content = await promisify(gzip)(JSON.stringify({
        format: 'code-typist-diagnostics-v1', entries, logs,
        loggingHealth: { dropped: this.dropped, failure: this.failure }
      }));
      const temporary = `${destination}.${randomUUID()}.tmp`;
      try {
        await fs.writeFile(temporary, content);
        await fs.rename(temporary, destination);
      } finally { await fs.rm(temporary, { force: true }); }
    });
    this.queue = task.catch(error => { this.failure = String(error); });
    return task;
  }

  flush(): Promise<void> { return this.queue; }
  close(): Promise<void> {
    this.event('session.close');
    this.closed = true;
    return this.flush();
  }
}
