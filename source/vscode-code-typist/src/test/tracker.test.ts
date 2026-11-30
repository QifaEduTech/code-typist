import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { ReferenceTracker, withEol } from '../tracker';

function original(text: string): ReferenceTracker { return new ReferenceTracker(text, text); }
function remove(t: ReferenceTracker, start: number, end: number): void {
  t.replace(start, t.text.slice(start, end), '');
}
function fill(t: ReferenceTracker, caret: number): void {
  let guard = 100_000;
  for (let plan = t.next(caret); plan; plan = t.next(caret)) {
    assert.ok(--guard > 0);
    t.replace(caret, '', plan.content, plan);
    caret += plan.content.length;
  }
}

test('multiple gaps filled in arbitrary order, and unrelated edits stay intact', () => {
  const source = 'a = 10\nb = 20\nc = 30\n';
  const t = original(source);
  remove(t, 11, 13);
  remove(t, 5, 6);
  fill(t, 10);
  fill(t, 5);
  assert.equal(t.text, source);
  t.replace(0, '', '# local\n');
  const at = t.text.indexOf('30');
  remove(t, at, at + 2);
  fill(t, at);
  assert.equal(t.text, '# local\n' + source);
  assert.equal(t.next(1), undefined);
});

test('repeated characters retain their exact origins through undo and redo', () => {
  const t = original('aaaa');
  remove(t, 1, 3);
  assert.equal(t.next(1)?.referenceOffset, 1);
  const p = t.next(1)!;
  t.replace(1, '', p.content, p);
  remove(t, 1, 2);
  t.apply([{ offset: 1, length: 0, text: 'a' }], 'undo');
  assert.equal(t.next(2)?.referenceOffset, 2);
  t.apply([{ offset: 1, length: 1, text: '' }], 'redo');
  assert.equal(t.next(1)?.referenceOffset, 1);
  fill(t, 1);
  assert.equal(t.text, 'aaaa');
});

test('batched deletion, grouped undo/redo and different replacement lengths', () => {
  const t = original('0123456789');
  t.apply([{ offset: 2, length: 2, text: '' }, { offset: 6, length: 2, text: '' }]);
  assert.equal(t.text, '014589');
  t.apply([{ offset: 2, length: 0, text: '23' }, { offset: 4, length: 0, text: '67' }], 'undo');
  assert.equal(t.text, '0123456789');
  t.apply([{ offset: 2, length: 2, text: '' }, { offset: 6, length: 2, text: '' }], 'redo');
  fill(t, 4);
  fill(t, 2);
  assert.equal(t.text, '0123456789');
  remove(t, 1, 2);
  remove(t, 1, 2);
  t.apply([{ offset: 1, length: 0, text: '12' }], 'undo');
  assert.equal(t.next(1), undefined);
  t.apply([{ offset: 1, length: 2, text: '' }], 'redo');
  fill(t, 1);
  assert.equal(t.text, '0123456789');
});

for (const eol of ['\n', '\r\n'] as const) {
  test(`newlines and indentation form one step (${JSON.stringify(eol)})`, () => {
    const source = withEol('if ok:\n    work()\nreturn ok\n', eol);
    const t = original(source);
    const gap = source.indexOf(eol);
    remove(t, gap, source.indexOf('return'));
    assert.equal(t.next(gap)?.content, eol + '    ');
    fill(t, gap);
    assert.equal(t.text, source);
    remove(t, gap, gap + eol.length);
    assert.equal(t.next(gap)?.content, eol);
    fill(t, gap);
    assert.equal(t.text, source);
  });
}

test('unknown replacement is not overwritten, but its deletion can be restored', () => {
  const t = original('abc');
  t.replace(1, 'b', 'X');
  assert.equal(t.next(2), undefined);
  remove(t, 1, 2);
  fill(t, 1);
  assert.equal(t.text, 'abc');
  remove(t, 0, 3);
  fill(t, 0);
  assert.equal(t.text, 'abc');
});

test('conservative startup inference never guesses ambiguous repeated characters', () => {
  const t = new ReferenceTracker('a = 10\nb = 20\nc = 30\n', 'a = 1\nb = \nc = 30\n');
  fill(t, 10);
  fill(t, 5);
  assert.equal(t.text, 'a = 10\nb = 20\nc = 30\n');
  const repeated = new ReferenceTracker('aaaa', 'aa');
  assert.equal(repeated.next(1), undefined);
  assert.equal(repeated.uncertainAt(1), true);
});

test('Unicode and CRLF cannot be split', () => {
  const t = original('a\uD83D\uDE00b');
  remove(t, 1, 3);
  assert.equal(t.next(1)?.content, '\uD83D\uDE00');
  fill(t, 1);
  assert.equal(t.text, 'a\uD83D\uDE00b');
  const broken = original('a\r\nb');
  remove(broken, 1, 2);
  assert.equal(broken.next(1), undefined);
});

test('stale plans and invalid batches cannot partially change state', () => {
  const t = original('abc');
  remove(t, 1, 2);
  const p = t.next(1)!;
  t.replace(1, '', 'X');
  assert.throws(() => t.replace(1, '', p.content, p));
  assert.equal(t.text, 'aXc');
  assert.throws(() => t.apply([{ offset: 0, length: 3, text: '' }, { offset: 1, length: 1, text: '' }]));
  assert.equal(t.text, 'aXc');
});

test('nearest jumps to the closest provable gap and never guesses', () => {
  const source = 'a = 10\nb = 20\nc = 30\n';
  const t = original(source);
  remove(t, 11, 13);
  remove(t, 5, 6);
  assert.equal(t.text, 'a = 1\nb = \nc = 30\n');
  assert.equal(t.nearest(0), 5);
  assert.equal(t.nearest(5), 5);
  assert.equal(t.nearest(t.text.length), 10);
  fill(t, t.nearest(t.text.length)!);
  fill(t, 5);
  assert.equal(t.text, source);
  assert.equal(t.nearest(0), undefined);

  const ties = original('abcdef');
  remove(ties, 1, 2);
  remove(ties, 3, 4);
  assert.equal(ties.text, 'acdf');
  assert.equal(ties.nearest(2), 1);
  assert.equal(ties.nearest(4), 3);

  const tail = original('abc');
  remove(tail, 2, 3);
  assert.equal(tail.nearest(0), 2);
  assert.equal(tail.nearest(2), 2);
  fill(tail, 2);
  assert.equal(tail.text, 'abc');

  const ambiguous = new ReferenceTracker('aaaa', 'aa');
  assert.equal(ambiguous.nearest(0), undefined);
  assert.equal(ambiguous.nearest(1), undefined);
});

test('snapshot validation rejects corrupt mappings and mismatched documents', () => {
  const t = original('aaaa');
  remove(t, 1, 3);
  const snap = t.snapshot();
  const restored = ReferenceTracker.restore('aaaa', 'aa', snap)!;
  assert.equal(restored.next(1)?.referenceOffset, 1);
  fill(restored, 1);
  assert.equal(restored.text, 'aaaa');
  assert.equal(ReferenceTracker.restore('bbbb', 'aa', snap), undefined);
  assert.equal(ReferenceTracker.restore('aaaa', 'a', snap), undefined);
  assert.throws(() => ReferenceTracker.restore('aaaa', 'aa', { ...snap, origins: [0, 0] }));
  assert.throws(() => ReferenceTracker.restore('aaaa', 'aa', { ...snap, origins: [0] }));
  assert.throws(() => ReferenceTracker.restore('aaaa', 'aa', {}));
});

let seed = 20261103;
function random(n: number): number {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return Math.floor(seed / 0x100000000 * n);
}
for (let trial = 0; trial < 400; trial++) {
  test(`random deletion and arbitrary gap restoration ${trial + 1}`, () => {
    const source = Array.from({ length: 100 }, () => 'aab ()\n\t'[random(8)]).join('');
    const t = original(source);
    for (let step = 0; step < 12 && t.text.length; step++) {
      const start = random(t.text.length);
      remove(t, start, start + 1 + random(t.text.length - start));
    }
    let attempts = 0;
    while (t.text !== source) {
      assert.ok(++attempts < 100);
      const available = Array.from({ length: t.text.length + 1 }, (_, i) => i).filter(i => t.next(i));
      assert.ok(available.length);
      fill(t, available[random(available.length)]);
    }
  });
}
