import { createHash } from 'node:crypto';

export interface Plan {
  documentOffset: number;
  referenceOffset: number;
  content: string;
}
export interface Change { offset: number; length: number; text: string }
interface State { text: string; origins: number[] }
export interface Snapshot extends State { version: 1; sourceHash: string }

export function hash(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export function withEol(text: string, eol: '\n' | '\r\n'): string {
  return text.replace(/\r\n|\r|\n/g, '\n').replace(/\n/g, eol);
}

function align(source: string, current: string, start = 0, end = source.length): number[] {
  const earliest = Array<number>(current.length).fill(-1);
  let cursor = start;
  let subsequence = true;
  for (let i = 0; i < current.length; i++) {
    while (cursor < end && source[cursor] !== current[i]) cursor++;
    if (cursor === end) { subsequence = false; break; }
    earliest[i] = cursor++;
  }
  if (subsequence) {
    cursor = end - 1;
    for (let i = current.length - 1; i >= 0; i--) {
      while (cursor >= start && source[cursor] !== current[i]) cursor--;
      if (earliest[i] !== cursor) earliest[i] = -1;
      cursor--;
    }
    return earliest;
  }
  const result = Array<number>(current.length).fill(-1);
  let prefix = 0;
  while (prefix < current.length && start + prefix < end && current[prefix] === source[start + prefix]) {
    result[prefix] = start + prefix;
    prefix++;
  }
  let right = current.length - 1;
  cursor = end - 1;
  while (right >= prefix && cursor >= start + prefix && current[right] === source[cursor]) {
    result[right--] = cursor--;
  }
  return result;
}

function boundary(text: string, offset: number): boolean {
  if (offset === 0 || offset === text.length) return true;
  const before = text.charCodeAt(offset - 1), after = text.charCodeAt(offset);
  return !(before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff)
    && !(text[offset - 1] === '\r' && text[offset] === '\n');
}

/** Each UTF-16 unit retains its reference origin, even when identical text repeats. */
export class ReferenceTracker {
  private state: State;
  private history: State[] = [];
  private future: State[] = [];
  private readonly sourceHash: string;

  constructor(readonly source: string, current: string) {
    this.state = { text: current, origins: align(source, current) };
    this.sourceHash = hash(source);
  }
  get text(): string { return this.state.text; }

  snapshot(): Snapshot {
    return { version: 1, sourceHash: this.sourceHash, text: this.text, origins: [...this.state.origins] };
  }

  static restore(source: string, current: string, saved: unknown): ReferenceTracker | undefined {
    if (!saved || typeof saved !== 'object') throw new Error('Invalid tracking snapshot');
    const s = saved as Snapshot;
    if (s.version !== 1 || typeof s.text !== 'string' || !Array.isArray(s.origins)) {
      throw new Error('Invalid tracking snapshot');
    }
    if (s.sourceHash !== hash(source) || s.text !== current) return undefined;
    if (s.origins.length !== current.length) throw new Error('Invalid mapping length');
    let previous = -1;
    for (let i = 0; i < current.length; i++) {
      const origin = s.origins[i];
      if (!Number.isInteger(origin) || origin < -1 || origin >= source.length ||
        (origin >= 0 && (origin <= previous || source[origin] !== current[i]))) {
        throw new Error('Invalid character mapping');
      }
      if (origin >= 0) previous = origin;
    }
    const tracker = new ReferenceTracker(source, current);
    tracker.state.origins = [...s.origins];
    return tracker;
  }

  /**
   * Nearest caret offset whose gap can be filled, searched outwards from the
   * given offset. Equal distances prefer the earlier offset so typing walks
   * the document top-down. Only provable gaps are returned, never a guess.
   */
  nearest(caret: number): number | undefined {
    if (!Number.isInteger(caret) || caret < 0 || caret > this.text.length) return undefined;
    const reach = Math.max(caret, this.text.length - caret);
    for (let distance = 0; distance <= reach; distance++) {
      const earlier = caret - distance;
      if (earlier >= 0 && this.next(earlier)) return earlier;
      if (distance === 0) continue;
      const later = caret + distance;
      if (later <= this.text.length && this.next(later)) return later;
    }
    return undefined;
  }

  next(caret: number): Plan | undefined {
    if (!Number.isInteger(caret) || caret < 0 || caret > this.text.length) return undefined;
    const origins = this.state.origins;
    const start = caret === 0 ? 0 : origins[caret - 1] < 0 ? -1 : origins[caret - 1] + 1;
    const stop = caret === origins.length ? this.source.length : origins[caret];
    if (start < 0 || stop < 0 || start >= stop || !boundary(this.source, start) || !boundary(this.source, stop)) {
      return undefined;
    }
    let end = start + (this.source.codePointAt(start)! > 0xffff ? 2 : 1);
    if (this.source[start] === '\r' && this.source[end] === '\n') end++;
    if (this.source[start] === '\n' || this.source[start] === '\r') {
      while (end < stop && (this.source[end] === ' ' || this.source[end] === '\t')) end++;
    }
    return { documentOffset: caret, referenceOffset: start, content: this.source.slice(start, end) };
  }

  gap(caret: number): string {
    const plan = this.next(caret);
    if (!plan) return '';
    const stop = this.state.origins[caret] ?? this.source.length;
    return this.source.slice(plan.referenceOffset, Math.min(stop, plan.referenceOffset + 32));
  }

  uncertainAt(caret: number): boolean {
    const origins = this.state.origins;
    return caret < 0 || caret > origins.length ||
      (caret > 0 && origins[caret - 1] < 0) || (caret < origins.length && origins[caret] < 0);
  }

  diagnostic(caret: number): Record<string, unknown> {
    const origins = this.state.origins;
    const valid = Number.isInteger(caret) && caret >= 0 && caret <= origins.length;
    const left = valid ? (caret === 0 ? 0 : origins[caret - 1] < 0 ? -1 : origins[caret - 1] + 1) : -1;
    const right = valid ? (caret === origins.length ? this.source.length : origins[caret]) : -1;
    const reason = !valid ? 'caret_out_of_range' : left < 0 && right < 0 ? 'both_anchors_unknown' :
      left < 0 ? 'left_anchor_unknown' : right < 0 ? 'right_anchor_unknown' :
      left === right ? 'no_gap' : left > right ? 'anchors_reversed' :
      !boundary(this.source, left) || !boundary(this.source, right) ? 'unicode_boundary' : 'ready';
    const begin = valid ? Math.max(0, caret - 12) : 0;
    return { reason, caret, sourceLength: this.source.length, documentLength: this.text.length,
      leftReference: left, rightReference: right, mappingStart: begin,
      mapping: origins.slice(begin, valid ? Math.min(origins.length, caret + 12) : 0),
      undoDepth: this.history.length, redoDepth: this.future.length };
  }

  replace(offset: number, removed: string, inserted: string, plan?: Plan): void {
    if (this.text.slice(offset, offset + removed.length) !== removed) throw new Error('Stale document');
    this.apply([{ offset, length: removed.length, text: inserted }], undefined, plan);
  }

  apply(changes: readonly Change[], reason?: 'undo' | 'redo', planned?: Plan): void {
    const ordered = [...changes].sort((a, b) => b.offset - a.offset);
    let text = this.text;
    let origins = this.state.origins;
    let previousOffset = text.length + 1;
    for (const change of ordered) {
      const { offset, length, text: inserted } = change;
      if (!Number.isInteger(offset) || !Number.isInteger(length) || offset < 0 || length < 0 ||
        offset + length > text.length || offset + length > previousOffset || offset === previousOffset) {
        throw new Error('Invalid document change');
      }
      previousOffset = offset;
      let added: number[];
      if (planned) {
        const actual = this.next(offset);
        if (ordered.length !== 1 || length !== 0 || !actual ||
          actual.documentOffset !== planned.documentOffset || actual.referenceOffset !== planned.referenceOffset ||
          inserted !== planned.content ||
          (actual.content !== inserted && (!/^\p{Script=Han}{1,16}$/u.test(inserted) ||
            !this.gap(offset).startsWith(inserted)))) {
          throw new Error('Stale insertion plan');
        }
        added = Array.from({ length: inserted.length }, (_, i) => planned.referenceOffset + i);
      } else {
        const left = offset === 0 ? 0 : origins[offset - 1] < 0 ? -1 : origins[offset - 1] + 1;
        const rightIndex = offset + length;
        const right = rightIndex === origins.length ? this.source.length : origins[rightIndex];
        added = left >= 0 && right >= left ? align(this.source, inserted, left, right) :
          Array<number>(inserted.length).fill(-1);
      }
      text = text.slice(0, offset) + inserted + text.slice(offset + length);
      origins = origins.slice(0, offset).concat(added, origins.slice(offset + length));
    }
    if (text === this.text) return;
    // VS Code can group several document events into one undo/redo operation.
    const stack = reason === 'undo' ? this.history : reason === 'redo' ? this.future : undefined;
    if (stack) {
      let match = stack.length - 1;
      while (match >= 0 && stack[match].text !== text) match--;
      if (match >= 0) {
        const destination = reason === 'undo' ? this.future : this.history;
        while (stack.length > match) {
          destination.push(this.state);
          this.state = stack.pop()!;
        }
        this.trim();
        return;
      }
    }
    this.history.push(this.state);
    this.future = [];
    this.state = { text, origins };
    this.trim();
  }

  private trim(): void {
    for (const stack of [this.history, this.future]) {
      let weight = stack.reduce((n, s) => n + s.origins.length, 0);
      while (stack.length > 256 || weight > 1_000_000) weight -= stack.shift()!.origins.length;
    }
  }
}
