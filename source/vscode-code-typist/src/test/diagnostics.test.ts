import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { DiagnosticLog } from '../diagnostics';
import { ReferenceTracker } from '../tracker';

test('journal rotates, escapes JSON, and exports only explicitly provided code', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'typist-log-test-'));
  const log = new DiagnosticLog(path.join(root, 'logs'), 1024);
  for (let i = 0; i < 90; i++) log.event('test', { index: i, escaped: '\n"\\中文' });
  await log.flush();
  const files = await fs.readdir(log.folder);
  assert.equal(files.length, 4);
  for (const name of files) {
    assert.ok((await fs.stat(path.join(log.folder, name))).size <= 1024);
    const lines = (await fs.readFile(path.join(log.folder, name), 'utf8')).trim().split('\n');
    for (const line of lines) assert.equal(JSON.parse(line).escaped, '\n"\\中文');
  }
  const report = path.join(root, 'report.json.gz');
  await log.export(report, { includeCode: false });
  let data = JSON.parse(gunzipSync(await fs.readFile(report)).toString());
  assert.equal(data.entries.reference, undefined);
  assert.ok(data.logs['events.jsonl']);
  await log.export(report, { reference: 'original-secret' });
  data = JSON.parse(gunzipSync(await fs.readFile(report)).toString());
  assert.equal(data.entries.reference, 'original-secret');
  await log.close();
});

test('I/O failures do not throw through document processing; export reports failure', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'typist-log-error-'));
  const file = path.join(root, 'file');
  await fs.writeFile(file, 'not a directory');
  const log = new DiagnosticLog(file);
  log.event('test');
  await log.flush();
  assert.ok(log.failure);
  await assert.rejects(log.export(path.join(file, 'bad.json.gz'), {}));
  await log.close();
});

test('bounded queue reports dropped records and remains usable', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'typist-log-queue-'));
  const log = new DiagnosticLog(root);
  for (let i = 0; i < 1500; i++) log.event('burst', { index: i });
  await log.flush();
  const rows = (await fs.readFile(path.join(root, 'events.jsonl'), 'utf8')).trim().split('\n').map(s => JSON.parse(s));
  assert.ok(rows.some(r => r.event === 'log.dropped' && r.count > 0));
  assert.ok(rows.length <= 1025);
  await log.close();
});

test('mapping diagnostics describe ambiguity, no-op and legitimate gaps without content', () => {
  const ambiguous = new ReferenceTracker('aaaa', 'aa');
  assert.equal(ambiguous.diagnostic(1).reason, 'both_anchors_unknown');
  assert.equal(ambiguous.diagnostic(0).reason, 'right_anchor_unknown');
  assert.equal(ambiguous.diagnostic(2).reason, 'left_anchor_unknown');
  assert.equal(ambiguous.diagnostic(-1).reason, 'caret_out_of_range');
  const known = new ReferenceTracker('abcdef', 'abcdef');
  known.replace(2, 'cd', '');
  assert.equal(known.diagnostic(2).reason, 'ready');
  assert.equal(known.diagnostic(1).reason, 'no_gap');
  assert.deepEqual(known.diagnostic(2).mapping, [0, 1, 4, 5]);
  assert.ok(!JSON.stringify(known.diagnostic(2)).includes('abcdef'));
});
