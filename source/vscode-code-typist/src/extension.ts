import { lookup } from './chinese';
import * as vscode from 'vscode';
import * as path from 'node:path';
import { hash, Plan, ReferenceTracker, withEol } from './tracker';
import { MAX_TEXT, Reference, Store } from './storage';
import { DiagnosticLog } from './diagnostics';
import * as fs from 'node:fs/promises';

interface Tracked { document: vscode.TextDocument; tracker: ReferenceTracker }
interface Pending { document: vscode.TextDocument; plan: Plan; version: number; observed: boolean }
type Row = { label: string; detail?: string; icon: string; command?: string };

class Panel implements vscode.TreeDataProvider<Row> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  constructor(private readonly rows: () => Row[]) {}
  refresh(): void { this.changed.fire(); }
  getChildren(): Row[] { return this.rows(); }
  getTreeItem(row: Row): vscode.TreeItem {
    const item = new vscode.TreeItem(row.label);
    item.description = row.detail;
    item.tooltip = row.detail ? `${row.label}\n${row.detail}` : row.label;
    item.iconPath = new vscode.ThemeIcon(row.icon);
    if (row.command) item.command = { command: row.command, title: row.label };
    return item;
  }
  dispose(): void { this.changed.dispose(); }
}

export class Controller implements vscode.Disposable {
  readonly store: Store;
  readonly log: DiagnosticLog;
  private readonly environment: Record<string, unknown>;
  private lastFailure?: Record<string, unknown>;
  private lastFailureKey?: string;
  private reference?: Reference;
  private readonly tracked = new Map<string, Tracked>();
  private target?: vscode.TextEditor;
  private armed = false;
  private epoch = 0;
  private queued = 0;
  private queue: Promise<void> = Promise.resolve();
  private pending?: Pending;
  private readonly previewStyle = vscode.window.createTextEditorDecorationType({});
  private readonly hint = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  private composing?: { plan: Plan; version: number; py: string; count: number; choices: string[] };

  private showingCandidates = false;
  private hideCandidates(): void {
    if (!this.showingCandidates) return;
    this.showingCandidates = false;
    if (vscode.window.activeTextEditor === this.target) {
      void vscode.commands.executeCommand('editor.action.hideHover').then(undefined, () => undefined);
    }
  }

  private clearComposition(): void {
    if (!this.composing) return;
    this.hideCandidates();
    this.composing = undefined;
    this.target?.setDecorations(this.previewStyle, []);
    this.hint.hide();
    void vscode.commands.executeCommand('setContext','codeTypist.composing',false);
  }

  private renderComposition(): void {
    const c = this.composing!;
    const editor = this.target!;
    const pos = editor.document.positionAt(c.plan.documentOffset);
    const text = c.py.slice(0,c.count);
    const ready = c.count === c.py.length;
    const config = vscode.workspace.getConfiguration('codeTypist');
    if (!ready) this.hideCandidates();
    const contentText = config.get('previewPinyin',true) ? text : '';
    if (ready && config.get('candidates',false) && !this.showingCandidates) {
      this.showingCandidates = true;
      void vscode.commands.executeCommand('editor.action.showHover',{focus:'noAutoFocus'})
        .then(undefined, () => { this.showingCandidates = false; });
    }
    editor.setDecorations(this.previewStyle, contentText ? [{
      range: new vscode.Range(pos,pos), renderOptions: {before: {contentText,
        textDecoration: 'underline', backgroundColor: new vscode.ThemeColor('editor.wordHighlightBackground')}}
    }] : []);
    this.hint.text = '拼音  ' + text + (ready ? '  [空格确认]' : '');
    this.hint.show();
    this.message = ready ? '拼音已完整，请按空格' : '正在输入拼音';
    this.scheduleRefresh();
  }
  private message = '尚未导入原稿';
  private storageError = false;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly panel: Panel;
  private refreshTimer?: NodeJS.Timeout;

  constructor(context: vscode.ExtensionContext) {
    const workspace = vscode.workspace.workspaceFile?.toString() ??
      vscode.workspace.workspaceFolders?.map(f => f.uri.toString()).sort().join('\n') ?? 'no-workspace';
    this.store = new Store(path.join(context.globalStorageUri.fsPath, 'workspaces', hash(workspace)));
    this.log = new DiagnosticLog(path.join(this.store.root, 'diagnostics'));
    this.environment = { pluginVersion: context.extension.packageJSON.version,
      vscode: vscode.version, node: process.version, os: process.platform, workspace: hash(workspace) };
    this.log.event('session.start', this.environment);
    this.panel = new Panel(() => this.rows());
    this.disposables.push(this.panel, this.previewStyle, this.hint,
      vscode.languages.registerHoverProvider('*', {
        provideHover: (doc,pos) => {
          const c = this.composing;
          if (!this.showingCandidates || !c || doc !== this.target?.document ||
              doc.offsetAt(pos) !== c.plan.documentOffset) return;
          const list = c.choices.map((w,i) => (i === 0 ? '**1. ' + w + '**' : (i+1) + '. ' + w));
          return new vscode.Hover(new vscode.MarkdownString(list.join('　　 ')), new vscode.Range(pos,pos));
        }
      }),
      vscode.workspace.onDidChangeConfiguration(e => {
        if (this.armed && e.affectsConfiguration('codeTypist')) this.pause('设置已改变，请重新接管');
      }),
      vscode.window.createTreeView('codeTypist.panel', { treeDataProvider: this.panel }),
      vscode.workspace.onDidChangeTextDocument(e => this.changed(e)),
      vscode.workspace.onDidOpenTextDocument(doc => this.opened(doc)),
      vscode.workspace.onDidCloseTextDocument(doc => {
        this.log.event('document.closed', { file: hash(doc.uri.toString()) });
        this.tracked.delete(doc.uri.toString());
        if (this.target?.document === doc) this.pause('文件已关闭');
      }),
      vscode.window.onDidChangeActiveTextEditor(editor => {
        if (this.armed && editor !== this.target) this.pause('已切换编辑器，接管已暂停');
        this.refresh();
      }),
      vscode.window.onDidChangeWindowState(state => {
        if (!state.focused) this.pause('窗口失去焦点，接管已暂停');
      }),
      vscode.window.onDidChangeTextEditorSelection(event => {
        if (event.textEditor === this.target) {
          const c = this.composing;
          if (c && (event.selections.length !== 1 || !event.selections[0].isEmpty ||
              event.textEditor.document.offsetAt(event.selections[0].active) !== c.plan.documentOffset)) {
            this.clearComposition();
            this.message = '光标已移动，已取消拼音';
            this.epoch++;
          } else if (!c && event.kind !== undefined) this.epoch++;
        }
        if (event.textEditor === this.target) this.log.event('caret.changed', { kind: event.kind, state: this.diagnosticState() });
        this.scheduleRefresh();
      }),
      vscode.workspace.registerTextDocumentContentProvider('code-typist-reference', {
        provideTextDocumentContent: () => this.reference?.text ?? ''
      })
    );
    const commands: Record<string, (...args: any[]) => unknown> = {
      show: async () => { this.pause(); await vscode.commands.executeCommand('codeTypist.panel.focus'); },
      importOpen: () => this.importOpen(),
      importDisk: () => this.importDisk(),
      start: () => this.start(),
      toggle: () => this.armed ? this.pause() : this.start(),
      pause: () => this.pause(),
      restore: () => this.restoreOriginal(),
      step: () => this.step(),
      confirm: () => this.step('confirm'),
      back: () => this.step('back'),
      cancel: () => this.step('cancel'),
      settings: () => { this.pause(); return vscode.commands.executeCommand('workbench.action.openSettings','@ext:local-typist.code-typist'); },
      block: () => undefined,
      preview: () => this.preview(),
      shortcuts: async () => {
        this.pause();
        await vscode.commands.executeCommand('workbench.action.openGlobalKeybindings', 'codeTypist');
      },
      openStorage: async () => {
        await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(path.join(this.store.root, 'reference.json')));
      },
      openLogs: async () => {
        await fs.mkdir(this.log.folder, { recursive: true });
        await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(this.log.folder));
      },
      exportDiagnostics: () => this.exportDiagnostics()
    };
    for (const [name, handler] of Object.entries(commands)) {
      this.disposables.push(vscode.commands.registerCommand(`codeTypist.${name}`, async (...args: any[]) => {
        this.log.event('command', { name });
        try { return await handler(...args); }
        catch (error) { this.fail(error); }
      }));
    }
    try {
      this.reference = this.store.loadReference();
      this.log.event('reference.loaded', { present: !!this.reference,
        length: this.reference?.text.length, hash: this.reference ? hash(this.reference.text) : undefined });
      if (this.reference) {
        this.message = '原稿已恢复，接管已暂停';
        for (const doc of vscode.workspace.textDocuments) this.opened(doc);
      }
    } catch (error) { this.fail(error); }
    void vscode.commands.executeCommand('setContext', 'codeTypist.active', false);
    void vscode.commands.executeCommand('setContext','codeTypist.composing',false);
    this.refresh();
  }

  private source(doc: vscode.TextDocument): string {
    return withEol(this.reference!.text, doc.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n');
  }

  private supported(doc: vscode.TextDocument): boolean {
    return !doc.isClosed && doc.uri.scheme !== 'code-typist-reference' &&
      (doc.isUntitled || vscode.workspace.fs.isWritableFileSystem(doc.uri.scheme) === true);
  }

  private opened(doc: vscode.TextDocument): void {
    if (!this.reference || !this.supported(doc) || this.tracked.has(doc.uri.toString())) return;
    try {
      if (doc.getText().length > MAX_TEXT) return;
      const tracker = this.store.loadTracker(this.reference, doc.uri.toString(), this.source(doc), doc.getText(),
        reason => this.log.event('tracking.load_reason', { file: hash(doc.uri.toString()), reason }));
      this.log.event('tracking.opened', { file: hash(doc.uri.toString()),
        mode: tracker ? 'saved_mapping' : this.store.hasTracker(this.reference, doc.uri.toString())
          ? 'rebuild_saved_mismatch' : 'no_saved_mapping', documentHash: hash(doc.getText()) });
      if (tracker || doc.uri.toString() === this.reference.uri || this.store.hasTracker(this.reference, doc.uri.toString())) {
        this.tracked.set(doc.uri.toString(), { document: doc, tracker: tracker ?? new ReferenceTracker(this.source(doc), doc.getText()) });
      }
    } catch (error) { this.fail(error); }
  }

  private ensure(doc: vscode.TextDocument): Tracked {
    const existing = this.tracked.get(doc.uri.toString());
    if (existing && existing.tracker.text === doc.getText() && existing.tracker.source === this.source(doc)) return existing;
    if (doc.getText().length > MAX_TEXT) throw new Error('目标文件超过 200 万字符，请拆分文件');
    const saved = this.store.loadTracker(this.reference!, doc.uri.toString(), this.source(doc), doc.getText(),
      reason => this.log.event('tracking.load_reason', { file: hash(doc.uri.toString()), reason }));
    this.log.event('tracking.ensure', { file: hash(doc.uri.toString()), mode: saved ? 'saved_mapping' : 'rebuild',
      hadLiveMapping: !!existing, documentHash: hash(doc.getText()), sourceHash: hash(this.source(doc)) });
    const tracked = { document: doc, tracker: saved ?? new ReferenceTracker(this.source(doc), doc.getText()) };
    this.tracked.set(doc.uri.toString(), tracked);
    this.persist(tracked);
    return tracked;
  }

  private persist(tracked: Tracked): void {
    this.store.saveTracker(this.reference!, tracked.document.uri.toString(), tracked.tracker);
    this.log.event('tracking.saved', { file: hash(tracked.document.uri.toString()), length: tracked.tracker.text.length });
  }

  private changed(event: vscode.TextDocumentChangeEvent): void {
    if (!event.contentChanges.length || !this.reference) return;
    const tracked = this.tracked.get(event.document.uri.toString());
    if (!tracked) return;
    const started = performance.now();
    this.log.event('document.change', { file: hash(event.document.uri.toString()), version: event.document.version,
      reason: event.reason, state: this.diagnosticState(), changes: event.contentChanges.map(c => ({
        offset: c.rangeOffset, removedLength: c.rangeLength, insertedLength: c.text.length,
        before: tracked.tracker.diagnostic(c.rangeOffset)
      })) });
    try {
      if (event.document.getText().length > MAX_TEXT) {
        this.tracked.delete(event.document.uri.toString());
        throw new Error('文件超过 200 万字符，已停止跟踪');
      }
      const pending = this.pending;
      const own = pending?.document === event.document && event.document.version === pending.version + 1 &&
        event.contentChanges.length === 1 && event.contentChanges[0].rangeOffset === pending.plan.documentOffset &&
        event.contentChanges[0].rangeLength === 0 && event.contentChanges[0].text === pending.plan.content;
      if (!own) {
        this.epoch++;
        if (this.armed && this.target?.document === event.document &&
            (this.composing || (!event.reason && event.contentChanges.some(c => c.text.length > 0)))) {
          this.pause('检测到外部输入，已暂停。请检查内容并切换为英文输入法');
          vscode.window.setStatusBarMessage('代码补全助手 · ' + this.message, 5500);
        }
      }
      if (tracked.tracker.source !== this.source(event.document)) {
        tracked.tracker = new ReferenceTracker(this.source(event.document), event.document.getText());
        this.pause('换行格式已改变，请重新开始接管');
      } else {
        const reason = event.reason === vscode.TextDocumentChangeReason.Undo ? 'undo' :
          event.reason === vscode.TextDocumentChangeReason.Redo ? 'redo' : undefined;
        tracked.tracker.apply(event.contentChanges.map(c => ({
          offset: c.rangeOffset, length: c.rangeLength, text: c.text
        })), reason, own ? pending.plan : undefined);
        if (tracked.tracker.text !== event.document.getText()) throw new Error('文档与位置记录不一致，接管已暂停');
      }
      if (own) pending.observed = true;
      this.persist(tracked);
      this.log.event('document.applied', { own, elapsedMs: performance.now() - started,
        file: hash(event.document.uri.toString()), changes: event.contentChanges.map(c =>
          tracked.tracker.diagnostic(c.rangeOffset + c.text.length)) });
      this.scheduleRefresh();
    } catch (error) {
      this.captureFailure(tracked, event.contentChanges[0].rangeOffset);
      this.tracked.delete(event.document.uri.toString());
      this.fail(error);
    }
  }

  async importDocument(doc: vscode.TextDocument, confirmed = false): Promise<void> {
    this.pause();
    if (!this.supported(doc)) throw new Error('请选择可编辑的代码文件');
    if (this.reference && !confirmed) {
      const answer = await vscode.window.showWarningMessage(
        '替换已保存的原稿？当前文件内容会成为新的参考，之前的补全位置不会沿用。',
        { modal: true }, '替换原稿');
      if (answer !== '替换原稿') return;
    }
    const text = doc.getText();
    const reference = this.store.import(text, path.basename(doc.fileName), doc.uri.toString());
    this.reference = reference;
    this.lastFailure = undefined;
    this.lastFailureKey = undefined;
    this.log.event('reference.imported', { hash: hash(reference.text), length: reference.text.length });
    this.storageError = false;
    this.tracked.clear();
    this.target = undefined;
    this.ensure(doc);
    this.message = '原稿已独立保存';
    this.refresh();
  }

  private async importOpen(): Promise<void> {
    this.pause();
    const uris = new Map<string, vscode.Uri>();
    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) {
        if (tab.input instanceof vscode.TabInputText) uris.set(tab.input.uri.toString(), tab.input.uri);
      }
    }
    const documents: vscode.TextDocument[] = [];
    for (const uri of uris.values()) {
      const doc = await vscode.workspace.openTextDocument(uri);
      if (this.supported(doc)) documents.push(doc);
    }
    const selected = await vscode.window.showQuickPick(documents.map(doc => ({
      label: path.basename(doc.fileName),
      description: doc.isDirty ? '未保存的编辑内容' : undefined,
      detail: doc.uri.fsPath,
      doc
    })), { title: '从已打开文件导入原稿', placeHolder: '选择包含完整代码的文件', matchOnDetail: true });
    if (selected) await this.importDocument(selected.doc);
  }

  private async importDisk(): Promise<void> {
    this.pause();
    const files = await vscode.window.showOpenDialog({ title: '选择完整的参考代码', canSelectMany: false, canSelectFolders: false });
    if (!files?.length) return;
    const doc = await vscode.workspace.openTextDocument(files[0]);
    await this.importDocument(doc);
  }

  async start(): Promise<void> {
    this.log.event('takeover.start_request', { state: this.diagnosticState() });
    if (!this.reference) {
      await vscode.window.showWarningMessage('请先在“代码补全助手”面板导入完整原稿');
      return;
    }
    if (this.storageError) throw new Error('保存记录失败，请修复存储目录权限后重新加载窗口');
    const editor = vscode.window.activeTextEditor;
    if (!editor || !this.supported(editor.document)) throw new Error('请先打开可编辑的目标代码文件');
    if (editor.selections.length !== 1 || !editor.selection.isEmpty) throw new Error('请保留一个光标，并取消文本选择');
    this.ensure(editor.document);
    this.clearComposition();
    this.target = editor;
    this.epoch++;
    this.armed = true;
    vscode.window.setStatusBarMessage('代码补全助手 · 请使用英文输入法，拼音输完按空格确认', 3500);
    this.log.event('takeover.started', { state: this.diagnosticState() });
    this.message = '正在接管';
    await vscode.commands.executeCommand('setContext', 'codeTypist.active', true);
    this.refresh();
  }

  pause(message = '接管已暂停'): void {
    this.log.event('takeover.paused', { reason: message, wasArmed: this.armed, epoch: this.epoch, queued: this.queued });
    this.clearComposition();
    this.armed = false;
    this.epoch++;
    this.message = message;
    void vscode.commands.executeCommand('setContext', 'codeTypist.active', false);
    this.refresh();
  }

  restoreOriginal(): Promise<void> {
    this.log.event('restore.request', { state: this.diagnosticState() });
    this.pause();
    const editor = vscode.window.activeTextEditor;
    const reference = this.reference;
    if (!reference) throw new Error('请先导入完整原稿');
    if (!editor || !this.supported(editor.document)) throw new Error('请打开可编辑的已跟踪代码文件');
    const doc = editor.document;
    if (!this.tracked.has(doc.uri.toString()) && doc.uri.toString() !== reference.uri &&
      !this.store.hasTracker(reference, doc.uri.toString())) {
      throw new Error('当前文件尚未跟踪，未恢复；请先确认目标并接管当前文件');
    }
    // Cancel queued keystrokes and wait for any editor edit already in flight.
    const task = this.queue.then(async () => {
      if (this.reference !== reference || vscode.window.activeTextEditor !== editor || !this.supported(doc)) {
        throw new Error('原稿或目标文件已改变，未恢复，请重新操作');
      }
      this.pause();
      const original = this.source(doc);
      if (doc.getText() === original) {
        this.message = '当前文件已是完整原稿，接管已暂停';
        this.refresh();
        return;
      }
      const offset = Math.min(doc.offsetAt(editor.selection.active), original.length);
      const applied = await editor.edit(edit => edit.replace(
        new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), original),
        { undoStopBefore: true, undoStopAfter: true });
      if (this.reference !== reference) throw new Error('恢复期间原稿已改变，接管已暂停；请检查文件或撤销');
      if (!applied || doc.getText() !== original) throw new Error('恢复后校验失败，请检查文件；可撤销本次操作');
      const tracked = { document: doc, tracker: new ReferenceTracker(original, original) };
      this.tracked.set(doc.uri.toString(), tracked);
      this.persist(tracked);
      if (vscode.window.activeTextEditor === editor) {
        const position = doc.positionAt(offset);
        editor.selections = [new vscode.Selection(position, position)];
        editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.Default);
      }
      this.pause('已恢复完整原稿，接管已暂停；可撤销，文件未主动保存');
      this.log.event('restore.success', { file: hash(doc.uri.toString()), length: original.length });
    });
    this.queue = task.catch(() => undefined);
    return task;
  }

  step(key: 'letter'|'confirm'|'back'|'cancel' = 'letter'): Promise<void> {
    if (!this.armed || !this.target) return Promise.resolve();
    if (this.queued >= 64) {
      this.pause('输入过快，接管已暂停');
      return Promise.resolve();
    }
    const epoch = this.epoch;
    this.queued++;
    const task = this.queue.then(async () => {
      if (!this.armed || epoch !== this.epoch || vscode.window.activeTextEditor !== this.target) {
        this.log.event('step.cancelled', { capturedEpoch: epoch, state: this.diagnosticState() });
        return;
      }
      const editor = this.target!;
      const doc = editor.document;
      if (editor.selections.length !== 1 || !editor.selection.isEmpty) {
        this.log.event('step.blocked_selection', { state: this.diagnosticState() });
        this.message = '已拦截：请保留一个光标并取消选择';
        this.refresh();
        return;
      }
      const tracked = this.ensure(doc);
      const caret = doc.offsetAt(editor.selection.active);
      const c = this.composing;
      if (!c && key !== 'letter') return;
      if (c && (c.version !== doc.version || c.plan.documentOffset !== caret)) {
        this.pause('拼音位置已变化，已暂停');
        return;
      }
      if (c && key !== 'confirm') {
        if (key === 'cancel' || (key === 'back' && --c.count === 0)) {
          this.clearComposition();
          this.message = '已取消拼音';
          this.scheduleRefresh();
          return;
        }
        if (key === 'letter' && c.count < c.py.length) c.count++;
        this.renderComposition();
        return;
      }
      if (c && c.count < c.py.length) return;
      const jumped = this.locate(tracked.tracker, caret);
      const offset = jumped ?? caret;
      const plan = c?.plan ?? tracked.tracker.next(offset);
      const config = vscode.workspace.getConfiguration('codeTypist');
      if (!c && plan && config.get('pinyin',true) && /^\p{Script=Han}/u.test(plan.content)) {
        const match = lookup(config.get('smartWords',true) ? tracked.tracker.gap(offset) : plan.content,
          config.get('pinyinDictionary',{}),config.get('candidates',false));
        if (match) {
          if (offset !== caret) {
            const pos = doc.positionAt(offset);
            editor.selection = new vscode.Selection(pos,pos);
            editor.revealRange(editor.selection);
          }
          this.composing = {plan: {...plan,content:match.word}, version:doc.version,
            py:match.py, count:1, choices:match.choices};
          this.renderComposition();
          await vscode.commands.executeCommand('setContext','codeTypist.composing',true);
          return;
        }
      }
      if (c) this.clearComposition();
      this.log.event('step.plan', { state: this.diagnosticState(), mapping: tracked.tracker.diagnostic(offset),
        jumped: offset !== caret, referenceOffset: plan?.referenceOffset, insertedLength: plan?.content.length });
      if (!plan) {
        if (tracked.tracker.uncertainAt(offset)) this.captureFailure(tracked, offset);
        this.message = tracked.tracker.uncertainAt(offset) ? '位置不确定，未写入字符' : '此处无缺失，仍在接管';
        if (tracked.tracker.uncertainAt(offset)) this.pause(this.message + '，接管已暂停');
        else this.refresh();
        return;
      }
      const pending: Pending = { document: doc, plan, version: doc.version, observed: false };
      this.pending = pending;
      try {
        const applied = await editor.edit(edit => edit.insert(doc.positionAt(offset), plan.content),
          { undoStopBefore: true, undoStopAfter: true });
        if (!applied || !pending.observed || doc.version !== pending.version + 1 ||
          tracked.tracker.text !== doc.getText()) {
          this.captureFailure(tracked, offset);
          throw new Error('插入期间文档发生变化，接管已暂停');
        }
        this.log.event('step.success', { version: doc.version, caret: offset + plan.content.length });
        if (!this.armed || this.epoch !== epoch || vscode.window.activeTextEditor !== editor) return;
        const position = doc.positionAt(offset + plan.content.length);
        editor.selection = new vscode.Selection(position, position);
        editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.Default);
        this.message = offset === caret ? '正在接管' : `已跳到第 ${doc.positionAt(offset).line + 1} 行，并补入缺失内容`;
        this.scheduleRefresh();
      } finally {
        this.pending = undefined;
      }
    }).catch(error => this.fail(error)).finally(() => { this.queued--; });
    this.queue = task;
    return task;
  }

  /** Caret to use for the next step: keep it when it has a gap, otherwise jump to the nearest one. */
  private locate(tracker: ReferenceTracker, caret: number): number | undefined {
    if (tracker.uncertainAt(caret) || tracker.next(caret)) return undefined;
    if (!vscode.workspace.getConfiguration('codeTypist').get<boolean>('autoJump', true)) return undefined;
    const target = tracker.nearest(caret);
    return target === undefined || target === caret ? undefined : target;
  }

  private async preview(): Promise<void> {
    this.pause();
    if (!this.reference) return;
    const uri = vscode.Uri.from({
      scheme: 'code-typist-reference', path: `/${this.reference.name}`, query: this.reference.id
    });
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri), { preview: true });
  }

  private fail(error: unknown): void {
    this.log.error('operation.failed', error);
    const text = error instanceof Error ? error.message : String(error);
    this.pause(text);
    if ((error as NodeJS.ErrnoException)?.code) this.storageError = true;
    void vscode.window.showErrorMessage(`代码补全助手：${text}`);
  }

  private rows(): Row[] {
    const editor = vscode.window.activeTextEditor;
    const tracker = editor ? this.tracked.get(editor.document.uri.toString())?.tracker : undefined;
    const plan = editor && tracker ? tracker.next(editor.document.offsetAt(editor.selection.active)) : undefined;
    return [
      { label: this.armed ? '接管中' : '已暂停', detail: this.message, icon: this.armed ? 'debug-start' : 'debug-pause' },
      { label: '参考原稿', detail: this.reference?.name ?? '未导入', icon: 'file-code', command: 'codeTypist.preview' },
      { label: '目标文件', detail: this.target ? path.basename(this.target.document.fileName) : '未绑定', icon: 'file' },
      { label: '下次补入', detail: plan ? JSON.stringify(plan.content) : '无确定的缺失字符', icon: 'insert' },
      { label: '从已打开文件导入原稿', icon: 'files', command: 'codeTypist.importOpen' },
      { label: '从磁盘文件导入原稿', icon: 'folder-opened', command: 'codeTypist.importDisk' },
      { label: '接管当前文件', icon: 'debug-start', command: 'codeTypist.start' },
      { label: '暂停接管', icon: 'debug-stop', command: 'codeTypist.pause' },
      { label: '恢复完整原稿', icon: 'discard', command: 'codeTypist.restore' },
      { label: '查看已保存原稿', icon: 'preview', command: 'codeTypist.preview' },
      { label: '中文输入设置与词库', icon: 'symbol-keyword', command: 'codeTypist.settings' },
      { label: '自定义快捷键', icon: 'settings-gear', command: 'codeTypist.shortcuts' },
      { label: '打开日志目录', icon: 'output', command: 'codeTypist.openLogs' },
      { label: '导出诊断包', icon: 'export', command: 'codeTypist.exportDiagnostics' },
      ...(this.log.failure ? [{ label: '日志写入失败', detail: this.log.failure, icon: 'warning' }] : [])
    ];
  }

  private scheduleRefresh(): void {
    if (!this.refreshTimer) this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined;
      this.refresh();
    }, 80);
  }

  private refresh(): void {
    if (!this.panel) return;
    this.panel.refresh();
  }

  get previewText(): string { return this.composing?.py.slice(0,this.composing.count) ?? ''; }

  inspect(): { armed: boolean; reference?: Reference; message: string; target?: string } {
    return { armed: this.armed, reference: this.reference, message: this.message, target: this.target?.document.uri.toString() };
  }

  dispose(): void {
    clearTimeout(this.refreshTimer);
    this.clearComposition();
    this.armed = false;
    this.epoch++;
    for (const item of this.disposables) item.dispose();
    void this.log.close();
  }

  private diagnosticState(): Record<string, unknown> {
    const editor = vscode.window.activeTextEditor;
    return { composingLength: this.composing?.count, armed: this.armed, epoch: this.epoch, queued: this.queued, message: this.message,
      target: this.target ? hash(this.target.document.uri.toString()) : undefined,
      active: editor ? hash(editor.document.uri.toString()) : undefined, version: editor?.document.version,
      length: editor?.document.getText().length, eol: editor?.document.eol,
      selections: editor?.selections.map(s => ({ anchor: editor.document.offsetAt(s.anchor),
        active: editor.document.offsetAt(s.active) })) };
  }

  private captureFailure(tracked: Tracked, offset: number): void {
    const key = `${tracked.document.uri}:${tracked.document.version}:${offset}`;
    if (key === this.lastFailureKey) return;
    this.lastFailureKey = key;
    this.lastFailure = { time: new Date().toISOString(), state: this.diagnosticState(),
      mapping: tracked.tracker.diagnostic(offset), source: tracked.tracker.source,
      current: tracked.document.getText(), tracking: tracked.tracker.snapshot() };
    this.log.event('failure.captured', { file: hash(tracked.document.uri.toString()),
      mapping: tracked.tracker.diagnostic(offset), documentHash: hash(tracked.document.getText()),
      trackerHash: hash(tracked.tracker.text) });
  }

  async exportDiagnostics(destination?: string, includeCode = false): Promise<void> {
    this.pause();
    if (!destination) {
      const choice = await vscode.window.showQuickPick(['仅日志和状态（不包含代码）', '包含原稿、当前代码及最近失败现场'],
        { title: '诊断包可能包含密钥或私人代码，发送前请检查；不会自动上传' });
      if (!choice) return;
      includeCode = choice.startsWith('包含');
      const uri = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(path.join(this.store.root, `CodeTypist-diagnostics-${Date.now()}.json.gz`)),
        filters: { '诊断包': ['json.gz'] }, title: '导出诊断包'
      });
      if (!uri) return;
      destination = uri.fsPath;
    }
    const doc = this.target?.document;
    const tracker = doc ? this.tracked.get(doc.uri.toString())?.tracker : undefined;
    const entries: Record<string, unknown> = { state: this.diagnosticState(), includeCode,
      environment: this.environment, sourceHash: this.reference ? hash(this.reference.text) : undefined,
      documentHash: doc && !doc.isClosed ? hash(doc.getText()) : undefined,
      notice: 'Local diagnostics. UTF-16 offsets. Exceptions may contain paths. Review before sharing.' };
    if (includeCode) Object.assign(entries, { reference: this.reference?.text,
      current: doc && !doc.isClosed ? doc.getText() : undefined, tracking: tracker?.snapshot(), lastFailure: this.lastFailure });
    this.log.event('export.request', { includeCode });
    await this.log.export(destination, entries);
    this.message = `诊断包已导出：${destination}`;
    this.refresh();
  }
}

export function activate(context: vscode.ExtensionContext): Controller {
  const controller = new Controller(context);
  context.subscriptions.push(controller);
  return controller;
}
