import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Store } from '../storage';
import { ReferenceTracker } from '../tracker';

test('reference and exact mapping survive a new Store instance', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'typist-unit-'));
  try {
    const store = new Store(root);
    assert.equal(store.loadReference(), undefined);
    const reference = store.import('aaaa', 'demo.py', 'file:///demo.py');
    const t = new ReferenceTracker('aaaa', 'aaaa');
    t.replace(1, 'aa', '');
    store.saveTracker(reference, reference.uri, t);
    const reopened = new Store(root);
    assert.deepEqual(reopened.loadReference(), reference);
    const restored = reopened.loadTracker(reference, reference.uri, 'aaaa', 'aa')!;
    assert.equal(restored.next(1)?.referenceOffset, 1);
    assert.equal(reopened.loadTracker(reference, reference.uri, 'aaaa', 'a'), undefined);
    const replacement = store.import('aaaa', 'other.py', 'file:///other.py');
    assert.notEqual(replacement.id, reference.id);
    assert.equal(store.loadTracker(replacement, reference.uri, 'aaaa', 'aa'), undefined);
    assert.throws(() => store.import('', 'empty', 'file:///empty'));
    assert.equal(store.loadReference()?.id, replacement.id);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('truncated storage fails explicitly without replacing the original', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'typist-unit-'));
  try {
    const store = new Store(root);
    fs.writeFileSync(path.join(root, 'reference.json'), '{"version":1');
    assert.throws(() => store.loadReference());
    assert.equal(fs.readFileSync(path.join(root, 'reference.json'), 'utf8'), '{"version":1');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
