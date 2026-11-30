import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { hash, ReferenceTracker } from './tracker';

export const MAX_TEXT = 2_000_000;
export interface Reference { version: 1; id: string; text: string; name: string; uri: string; importedAt: string }

export class Store {
  constructor(readonly root: string) {}

  private read(file: string): unknown {
    if (!fs.existsSync(file)) return undefined;
    if (fs.statSync(file).size > 32_000_000) throw new Error('保存的记录过大，已停止读取');
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }

  private write(file: string, value: unknown): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify(value), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(temporary, file);
    } finally {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    }
  }

  loadReference(): Reference | undefined {
    const value = this.read(path.join(this.root, 'reference.json')) as Reference | undefined;
    if (!value) return undefined;
    if (value.version !== 1 || typeof value.text !== 'string' || value.text.length > MAX_TEXT ||
      typeof value.id !== 'string' || !/^[a-f0-9-]{36}$/.test(value.id) ||
      typeof value.name !== 'string' || typeof value.uri !== 'string' || typeof value.importedAt !== 'string') {
      throw new Error('原稿记录损坏，请重新导入；现有文件未被修改');
    }
    return value;
  }

  import(text: string, name: string, uri: string): Reference {
    if (!text.length) throw new Error('原稿为空，请选择包含完整代码的文件');
    if (text.length > MAX_TEXT) throw new Error('原稿超过 200 万字符，请拆分文件');
    const reference: Reference = { version: 1, id: randomUUID(), text, name, uri, importedAt: new Date().toISOString() };
    this.write(path.join(this.root, 'reference.json'), reference);
    return reference;
  }

  private trackingFile(reference: Reference, uri: string): string {
    return path.join(this.root, 'tracking', reference.id, `${hash(uri)}.json`);
  }

  loadTracker(reference: Reference, uri: string, source: string, current: string,
    report: (reason: string) => void = () => undefined): ReferenceTracker | undefined {
    const saved = this.read(this.trackingFile(reference, uri));
    if (!saved) report('no_saved_mapping');
    else if (typeof saved === 'object') {
      const snapshot = saved as { sourceHash?: string; text?: string };
      report(snapshot.sourceHash !== hash(source) ? 'reference_mismatch' :
        snapshot.text !== current ? 'document_mismatch' : 'validate_saved_mapping');
    }
    return saved ? ReferenceTracker.restore(source, current, saved) : undefined;
  }

  hasTracker(reference: Reference, uri: string): boolean {
    return fs.existsSync(this.trackingFile(reference, uri));
  }

  saveTracker(reference: Reference, uri: string, tracker: ReferenceTracker): void {
    this.write(this.trackingFile(reference, uri), tracker.snapshot());
  }
}
