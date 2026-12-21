import * as vscode from 'vscode';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Controller } from '../extension';
import { Cdp } from './cdp';
import { gunzipSync } from 'node:zlib';

const delay = (ms = 60) => new Promise(resolve => setTimeout(resolve, ms));
let checks = 0;
async function check(name: string, action: () => Promise<void>): Promise<void> {
  await action();
  checks++;
  console.log(`PASS host: ${name}`);
}
async function caret(editor: vscode.TextEditor, offset: number): Promise<void> {
  const pos = editor.document.positionAt(offset);
  editor.selection = new vscode.Selection(pos, pos);
  await delay();
}
async function remove(editor: vscode.TextEditor, start: number, end: number): Promise<void> {
  assert.ok(await editor.edit(edit => edit.delete(
    new vscode.Range(editor.document.positionAt(start), editor.document.positionAt(end)))));
  await caret(editor, start);
}
async function step(): Promise<void> { await vscode.commands.executeCommand('codeTypist.step'); }
async function start(): Promise<void> { await vscode.commands.executeCommand('codeTypist.start'); }
async function fill(editor: vscode.TextEditor, source: string): Promise<void> {
  let guard = source.length + 10;
  while (editor.document.getText() !== source) {
    assert.ok(--guard > 0, 'Restoration loop exhausted');
    const before = editor.document.getText();
    await step();
    const ctrl = vscode.extensions.getExtension<Controller>('local-typist.code-typist')!.exports;
    for (let n=0; ctrl.previewText && n<100; n++) {
      await vscode.commands.executeCommand('codeTypist.confirm');
      if (ctrl.previewText) await step();
    }
    assert.notEqual(editor.document.getText(), before, 'No progress at caret');
  }
}

export async function run(): Promise<void> {
  const workspace = process.env.CODE_TYPIST_TEST_WORKSPACE!;
  const extension = vscode.extensions.getExtension<Controller>('local-typist.code-typist')!;
  assert.ok(extension, 'Development extension exists');
  const controller = await extension.activate();
  const phase = process.env.CODE_TYPIST_TEST_PHASE;
  const file = path.join(workspace, 'sample.py');
  async function document(text: string): Promise<vscode.TextEditor> {
    controller.pause();
    if (!fs.existsSync(file)) fs.writeFileSync(file, text);
    const doc = await vscode.workspace.openTextDocument(file);
    const editor = await vscode.window.showTextDocument(doc, { preview: false });
    await editor.edit(edit => {
      edit.setEndOfLine(text.includes('\r\n') ? vscode.EndOfLine.CRLF : vscode.EndOfLine.LF);
      edit.replace(new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), text);
    });
    await caret(editor, 0);
    await controller.importDocument(doc, true);
    return editor;
  }

  if (phase === 'restart') {
    await check('reference and exact repeated-character mapping survive actual process restart', async () => {
      assert.equal(controller.inspect().reference?.text, 'aaaa');
      assert.equal(controller.inspect().armed, false);
      const doc = await vscode.workspace.openTextDocument(file);
      assert.equal(doc.getText(), 'aa');
      const editor = await vscode.window.showTextDocument(doc);
      await caret(editor, 1);
      const cdp = await Cdp.connect(process.env.CODE_TYPIST_TEST_CDP!);
      try {
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await cdp.send('Page.bringToFront');
        await delay(150);
        await cdp.key('r', 'KeyR', 82, 3);
        await delay(200);
        assert.equal(controller.inspect().armed, true, 'User shortcut must survive restart');
      } finally { cdp.dispose(); }
      await step();
      assert.equal(doc.getText(), 'aaa');
      assert.equal(doc.offsetAt(editor.selection.active), 2);
      await step();
      assert.equal(doc.getText(), 'aaaa');
      await remove(editor, 0, 4);
      await vscode.commands.executeCommand('codeTypist.restore');
      assert.equal(doc.getText(), 'aaaa', 'Whole restore uses persisted reference after process restart');
      assert.equal(controller.inspect().armed, false);
      assert.ok(await doc.save());
      await controller.log.flush();
      const lines = fs.readFileSync(path.join(controller.log.folder, 'events.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s));
      assert.ok(new Set(lines.map(row => row.session)).size >= 2, 'Journal survives an actual process restart');
    });
  } else {
    await check('restore refuses a missing reference', async () => {
      assert.throws(() => controller.restoreOriginal(), /请先导入/);
    });
    await check('ambiguous location is logged and explicit exports preserve failure evidence without changing original', async () => {
      const editor = await document('abcdef-secret');
      await editor.edit(edit => edit.insert(new vscode.Position(0, 2), 'Z'));
      await caret(editor, 3);
      await start();
      await step();
      assert.equal(editor.document.getText(), 'abZcdef-secret');
      assert.match(controller.inspect().message, /位置不确定/);
      const report = path.join(workspace, 'diagnostics.json.gz');
      await controller.exportDiagnostics(report, false);
      let data = JSON.parse(gunzipSync(fs.readFileSync(report)).toString());
      assert.equal(data.entries.reference, undefined);
      assert.equal(data.entries.environment.pluginVersion, extension.packageJSON.version);
      assert.ok(!JSON.stringify(data).includes('abcdef-secret'), 'Metadata export excludes source');
      assert.ok(Object.values(data.logs).some(s => String(s).includes('left_anchor_unknown')));
      await controller.restoreOriginal();
      await controller.exportDiagnostics(report, true);
      data = JSON.parse(gunzipSync(fs.readFileSync(report)).toString());
      assert.equal(data.entries.reference, 'abcdef-secret');
      assert.equal(data.entries.lastFailure.current, 'abZcdef-secret', 'Failure remains available after restore');
      assert.equal(data.entries.lastFailure.mapping.reason, 'left_anchor_unknown');
      assert.equal(controller.store.loadReference()?.text, 'abcdef-secret');
      assert.equal(controller.inspect().armed, false);
    });
    await check('import uses unsaved editor content and stores it immediately', async () => {
      const editor = await document('initial = True\n');
      await editor.edit(edit => edit.insert(new vscode.Position(0, 0), '# unsaved\n'));
      assert.ok(editor.document.isDirty);
      await controller.importDocument(editor.document, true);
      assert.equal(controller.store.loadReference()?.text, '# unsaved\ninitial = True\n');
      await remove(editor, 0, editor.document.getText().length);
      assert.equal(controller.store.loadReference()?.text, '# unsaved\ninitial = True\n');
    });

    for (const eol of ['\n', '\r\n']) {
      await check(`whole restore, undo, redo and subsequent typing with ${JSON.stringify(eol)}`, async () => {
        const source = ['def sample():', '    return "中文😀"', ''].join(eol);
        const editor = await document(source);
        await editor.edit(edit => edit.setEndOfLine(eol === '\r\n' ? vscode.EndOfLine.CRLF : vscode.EndOfLine.LF));
        await controller.importDocument(editor.document, true);
        const doc = editor.document;
        const original = doc.getText();
        const snapshot = controller.store.loadReference();
        await editor.edit(edit => edit.replace(new vscode.Range(doc.positionAt(0), doc.positionAt(original.length)),
          'broken "text'));
        const damaged = doc.getText();
        await start();
        editor.selection = new vscode.Selection(0, 0, 0, 3);
        await vscode.commands.executeCommand('codeTypist.restore');
        assert.equal(doc.getText(), original);
        assert.equal(controller.inspect().armed, false);
        assert.deepEqual(controller.store.loadReference(), snapshot);
        await vscode.commands.executeCommand('undo');
        await delay();
        assert.equal(doc.getText(), damaged, 'Single undo restores damaged contents');
        await vscode.commands.executeCommand('redo');
        await delay();
        assert.equal(doc.getText(), original);
        await vscode.commands.executeCommand('codeTypist.restore');
        await vscode.commands.executeCommand('undo');
        await delay();
        assert.equal(doc.getText(), damaged, 'No-op restore adds no undo entry');
        await controller.restoreOriginal();
        await remove(editor, 0, doc.getText().length);
        await start();
        await fill(editor, original);
        await controller.restoreOriginal();
      });

      await check(`direct edits restore exact Python indentation and quoting with ${JSON.stringify(eol)}`, async () => {
        const source = [
          'async def stop_irrigation(self) -> bool:',
          '    ok = mqtt_client.publish_irrigation(IrrigationCommand(action="stop"))',
          '    if ok and mqtt_client.protocol != "strawberry":',
          '        await self._update_actuator("irrigation", False)',
          '        await self._update_actuator("pump", False)',
          '    return ok',
          '',
          'async def control_actuator(self, key: str, value: bool) -> bool:',
          '    return True',
          ''
        ].join(eol);
        const editor = await document(source);
        await editor.edit(edit => edit.setEndOfLine(eol === '\r\n' ? vscode.EndOfLine.CRLF : vscode.EndOfLine.LF));
        await controller.importDocument(editor.document, true);
        const gap = source.indexOf(eol);
        await remove(editor, gap, source.indexOf('    return ok'));
        await start();
        await step();
        assert.equal(editor.document.getText().slice(gap, gap + eol.length + 4), eol + '    ');
        await fill(editor, source);
        const before = editor.document.getText();
        await step();
        assert.equal(editor.document.getText(), before);
        assert.equal(controller.inspect().armed, true);
      });
    }

    await check('native delete, undo and redo preserve exact repeated-letter positions', async () => {
      const editor = await document('aaaa');
      await remove(editor, 1, 3);
      await start();
      await step();
      assert.equal(editor.document.getText(), 'aaa');
      await vscode.commands.executeCommand('deleteLeft');
      await delay();
      assert.equal(editor.document.getText(), 'aa');
      await vscode.commands.executeCommand('undo');
      await delay();
      assert.equal(editor.document.getText(), 'aaa');
      await vscode.commands.executeCommand('redo');
      await delay();
      assert.equal(editor.document.getText(), 'aa');
      await caret(editor, 1);
      await fill(editor, 'aaaa');
    });

    await check('selection and multiple carets never get overwritten', async () => {
      const editor = await document('abcdef');
      await remove(editor, 2, 4);
      await start();
      editor.selection = new vscode.Selection(0, 0, 0, 1);
      await delay();
      await step();
      assert.equal(editor.document.getText(), 'abef');
      editor.selections = [new vscode.Selection(0, 1, 0, 1), new vscode.Selection(0, 2, 0, 2)];
      await delay();
      await step();
      assert.equal(editor.document.getText(), 'abef');
      await caret(editor, 2);
      await fill(editor, 'abcdef');
    });

    await check('batched edits from multiple deletions preserve separate gaps', async () => {
      const editor = await document('0123456789');
      await editor.edit(edit => {
        edit.delete(new vscode.Range(0, 2, 0, 4));
        edit.delete(new vscode.Range(0, 6, 0, 8));
      });
      await caret(editor, 4);
      await start();
      await step();
      await step();
      await caret(editor, 2);
      await fill(editor, '0123456789');
    });

    await check('switching file pauses and paused deletion is still tracked', async () => {
      const editor = await document('abcdef');
      await start();
      const other = await vscode.workspace.openTextDocument({ content: 'unrelated' });
      await vscode.window.showTextDocument(other);
      await delay();
      assert.equal(controller.inspect().armed, false);
      assert.throws(() => controller.restoreOriginal(), /尚未跟踪/);
      assert.equal(other.getText(), 'unrelated', 'Whole restore must not touch an unrelated active file');
      const returned = await vscode.window.showTextDocument(editor.document);
      await remove(returned, 2, 4);
      await start();
      await fill(returned, 'abcdef');
    });

    await check('queued keystrokes serialize without skipping or duplicate insertion', async () => {
      const editor = await document('0123456789');
      await remove(editor, 0, 10);
      await start();
      await Promise.all(Array.from({ length: 15 }, () => step()));
      assert.equal(editor.document.getText(), '0123456789', JSON.stringify(controller.inspect()));
    });

    await check('whole restore cancels queued typing and handles an in-flight edit', async () => {
      const editor = await document('0123456789');
      await remove(editor, 0, 10);
      await start();
      const first = step();
      await Promise.resolve();
      const queued = Array.from({ length: 8 }, () => step());
      await controller.restoreOriginal();
      await Promise.all([first, ...queued]);
      assert.equal(editor.document.getText(), '0123456789');
      assert.equal(controller.inspect().armed, false);
      assert.equal(controller.store.loadReference()?.text, '0123456789');
    });

    await check('Chinese preview, real keys, early space, save, backspace, confirmation and undo', async () => {
      const editor = await document('# 获取土壤');
      await remove(editor,2,6);
      await start();
      const cdp = await Cdp.connect(process.env.CODE_TYPIST_TEST_CDP!);
      try {
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await cdp.send('Page.bringToFront'); await delay(250);
        const x = async () => { await cdp.key('x','KeyX',88,0,'x'); await delay(90); };
        const space = async () => { await cdp.key(' ','Space',32,0,' '); await delay(90); };
        await x(); await x(); await space();
        assert.equal(controller.previewText,'hu');
        await cdp.key('Backspace','Backspace',8); await delay(150);
        assert.equal(controller.previewText,'h');
        for(let i=0;i<6;i++) await x();
        assert.equal(controller.previewText,'huoqu');
        assert.equal(editor.document.getText(),'# ');
        await editor.document.save();
        assert.equal(fs.readFileSync(file,'utf8'),'# ');
        const shot = await cdp.send('Page.captureScreenshot',{format:'png'});
        fs.writeFileSync(path.join(workspace,'preview.png'),Buffer.from(shot.data,'base64'));
        await space(); await space();
        assert.equal(editor.document.getText(),'# 获取');
        await vscode.commands.executeCommand('undo'); await delay();
        assert.equal(editor.document.getText(),'# ');
        await x(); await cdp.key('Escape','Escape',27); await delay();
        assert.equal(controller.previewText,'');
        assert.equal(controller.inspect().armed,false);
      } finally { cdp.dispose(); }
    });
    await check('unexpected input pauses and uncertain caret cannot jump to second gap', async () => {
      const ed=await document('A中文B测试C');
      await remove(ed,4,6); await remove(ed,1,3); await start(); await step();
      await ed.edit(e=>e.insert(ed.selection.active,'你')); await delay();
      assert.equal(controller.inspect().armed,false);
      assert.equal(controller.previewText,'');
      await caret(ed,2); await start(); await step();
      assert.equal(ed.document.getText(),'A你BC');
      assert.equal(controller.inspect().armed,false);
    });
    await check('mixed text, queued keys and partial deletion',async()=>{
      const src='通过MQTT协议获取传感器数据，当前温度为：25℃';
      const ed=await document(src); await remove(ed,0,src.length); await start();
      await Promise.all([...Array.from('tongguo',()=>controller.step()),controller.step('confirm'),controller.step('confirm')]);
      assert.equal(ed.document.getText(),'通过');
      await fill(ed,src);
      await remove(ed,1,2); await fill(ed,src);
    });
    await check('candidate popup keeps keyboard focus and IME composition pauses takeover', async () => {
      const cfg=vscode.workspace.getConfiguration('codeTypist');
      await cfg.update('candidates',true,vscode.ConfigurationTarget.Global);
      const cdp=await Cdp.connect(process.env.CODE_TYPIST_TEST_CDP!);
      try {
        await delay(300);
        const ed=await document('# 湿度中文');
        await remove(ed,2,6); await start();
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await cdp.send('Page.bringToFront'); await delay(250);
        for(const _ of 'shidu') await step();
        await delay(550);
        const dom=await cdp.send('Runtime.evaluate',{expression:'document.body.innerText',returnByValue:true});
        assert.ok(dom.result.value.includes('适度'),'candidate popup visible');
        await cdp.key(' ','Space',32,0,' '); await delay(250);
        assert.equal(ed.document.getText(),'# 湿度');
        await cdp.key('x','KeyX',88,0,'x'); await delay(150);
        assert.equal(controller.previewText,'z','editor receives next key after closing popup');
        await cdp.key('z','KeyZ',90,process.platform==='darwin'?4:2); await delay(150);
        assert.equal(controller.previewText,'');
        assert.equal(ed.document.getText(),'# 湿度');
        await cdp.send('Input.imeSetComposition',{text:'ni',selectionStart:2,selectionEnd:2});
        await delay(150);
        await cdp.send('Input.insertText',{text:'你'}); await delay(150);
        assert.equal(controller.inspect().armed,false);
        assert.equal(ed.document.getText(),'# 湿度你');
        await controller.restoreOriginal();
        assert.equal(ed.document.getText(),'# 湿度中文');
      } finally { cdp.dispose(); await cfg.update('candidates',undefined,vscode.ConfigurationTarget.Global); }
    });
    await check('custom pronunciation, caret movement, restore, legacy mode and file switching',async()=>{
      const cfg=vscode.workspace.getConfiguration('codeTypist');
      const set=async(k:string,v:unknown)=>{
        await cfg.update(k,v,vscode.ConfigurationTarget.Global);
        await delay(180);
      };
      try {
        await set('pinyinDictionary',{'重庆':'cq'});
        const ed=await document('A重庆B');
        await remove(ed,1,3); await start(); await step(); await step();
        assert.equal(controller.previewText,'cq');
        await caret(ed,0); assert.equal(controller.previewText,'');
        await step(); await step(); await controller.step('confirm');
        assert.equal(ed.document.getText(),'A重庆B');
        await remove(ed,1,3); await step(); await controller.restoreOriginal();
        assert.equal(controller.previewText,'');
        assert.equal(ed.document.getText(),'A重庆B');
        await set('pinyin',false);
        await remove(ed,1,3); await start(); await step();
        assert.equal(ed.document.getText(),'A重B');
        await set('pinyin',true); await start(); await step();
        assert.ok(controller.previewText);
        await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({content:'other'}));
        await delay();
        assert.equal(controller.previewText,'');
        assert.equal(controller.inspect().armed,false);
      } finally {
        await set('pinyin',undefined); await set('pinyinDictionary',undefined);
      }
    });
    await check('real renderer keyboard events honor start, letters, blocking, pause and panel shortcuts', async () => {
      const cdp = await Cdp.connect(process.env.CODE_TYPIST_TEST_CDP!);
      try {
        const editor = await document('abcdef');
        await remove(editor, 1, 5);
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await cdp.send('Page.bringToFront');
        await delay(200);
        await cdp.key(',', 'Comma', 188, 3);
        await delay(200);
        assert.equal(controller.inspect().armed, true, 'Ctrl+Alt+, must start');
        await cdp.key('x', 'KeyX', 88, 0, 'x');
        await delay(200);
        assert.equal(editor.document.getText(), 'abf', 'x must insert b from reference');
        await cdp.key(' ', 'Space', 32, 0, ' ');
        await cdp.key('Enter', 'Enter', 13);
        await cdp.key('Tab', 'Tab', 9);
        await cdp.key('7', 'Digit7', 55, 0, '7');
        await cdp.key('"', 'Quote', 222, 8, '"');
        await delay(200);
        assert.equal(editor.document.getText(), 'abf', 'nonletter keys must not alter text');
        await cdp.key('Y', 'KeyY', 89, 8, 'Y');
        await delay(200);
        assert.equal(editor.document.getText(), 'abcf');
        await cdp.key('.', 'Period', 190, 3);
        await delay(200);
        assert.equal(controller.inspect().armed, false, 'Ctrl+Alt+. must pause');
        await cdp.key('x', 'KeyX', 88, 0, 'x');
        await delay(200);
        assert.equal(editor.document.getText(), 'abcxf', 'paused typing must be native');
        await cdp.key('Backspace', 'Backspace', 8);
        await delay(200);
        await cdp.key('.', 'Period', 190, 3);
        await delay(200);
        assert.equal(controller.inspect().armed, true, 'Ctrl+Alt+. must resume');
        await cdp.key('Escape', 'Escape', 27);
        await delay(200);
        assert.equal(controller.inspect().armed, false, 'Esc must pause');
        await cdp.key('/', 'Slash', 191, 3);
        await delay(300);
        assert.equal(editor.document.getText(), 'abcdef', 'Ctrl+Alt+/ restores the full reference');
        assert.equal(controller.inspect().armed, false, 'Restore leaves takeover paused');
        await cdp.key('z', 'KeyZ', 90, process.platform === 'darwin' ? 4 : 2);
        await delay(200);
        assert.equal(editor.document.getText(), 'abcf', 'Ctrl+Z undoes only the whole restore');
        const beforePanel = await cdp.send('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true });
        assert.ok(!beforePanel.result.value.includes('从已打开文件导入原稿'),
          'Typing, pause, restore and undo do not automatically open the panel');
        await cdp.key('h', 'KeyH', 72, 3);
        await delay(1200);
        const dom = await cdp.send('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true });
        assert.ok(dom.result.value.includes('从已打开文件导入原稿'), 'Chinese panel actions must be visible');
        assert.ok(dom.result.value.includes('恢复完整原稿'), 'Whole restore action is visible');
        assert.ok(dom.result.value.includes('导出诊断包'), 'Diagnostic export action is visible');
        const screenshot = await cdp.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(workspace, 'panel.png'), Buffer.from(screenshot.data, 'base64'));
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: 1000, height: 700, deviceScaleFactor: 1, mobile: false
        });
        await delay(300);
        const compact = await cdp.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(workspace, 'panel-compact.png'), Buffer.from(compact.data, 'base64'));
        await cdp.send('Emulation.clearDeviceMetricsOverride');
        await vscode.commands.executeCommand('codeTypist.shortcuts');
        await delay(500);
        const shortcuts = await cdp.send('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true });
        assert.ok(shortcuts.result.value.includes('接管当前文件'), 'Shortcut editor must show typist commands');
        await vscode.window.showTextDocument(editor.document);
      } finally { cdp.dispose(); }
    });

    await check('close and reopen restores the original, then leaves a saved gap for restart', async () => {
      const editor = await document('aaaa');
      await remove(editor, 1, 3);
      assert.ok(await editor.document.save());
      const tab = vscode.window.tabGroups.all.flatMap(group => group.tabs).find(tab =>
        tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === editor.document.uri.toString());
      assert.ok(tab);
      assert.ok(await vscode.window.tabGroups.close(tab));
      await delay(200);
      assert.ok(!vscode.window.tabGroups.all.flatMap(group => group.tabs).some(tab =>
        tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === editor.document.uri.toString()),
        'File tab must really close');
      const reopened = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file));
      await caret(reopened, 1);
      await start();
      await fill(reopened, 'aaaa');
      await remove(reopened, 1, 3);
      assert.ok(await reopened.document.save());
      assert.equal(controller.store.loadReference()?.text, 'aaaa');
    });
  }
  controller.pause();
  await controller.log.flush();
  fs.writeFileSync(path.join(workspace, `result-${phase}.json`), JSON.stringify({
    phase, checks, vscode: vscode.version, passed: true, at: new Date().toISOString()
  }, null, 2));
  console.log(`Host ${phase}: ${checks} checks passed on VS Code ${vscode.version}`);
}
