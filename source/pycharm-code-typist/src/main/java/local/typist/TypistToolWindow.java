package local.typist;

import com.intellij.openapi.command.WriteCommandAction;
import com.intellij.openapi.editor.Document;
import com.intellij.openapi.editor.Editor;
import com.intellij.openapi.editor.EditorFactory;
import com.intellij.openapi.editor.ScrollType;
import com.intellij.openapi.project.DumbAware;
import com.intellij.openapi.project.DumbAwareAction;
import com.intellij.openapi.actionSystem.AnActionEvent;
import com.intellij.openapi.wm.ToolWindowManager;
import com.intellij.openapi.editor.event.DocumentEvent;
import com.intellij.openapi.editor.event.DocumentListener;
import com.intellij.openapi.fileEditor.FileEditorManager;
import com.intellij.openapi.fileEditor.FileDocumentManager;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.startup.StartupActivity;
import com.intellij.openapi.options.ShowSettingsUtil;
import com.intellij.openapi.options.SearchableConfigurable;
import com.intellij.openapi.application.PathManager;
import com.intellij.openapi.application.ReadAction;
import com.intellij.openapi.application.WriteIntentReadAction;
import com.intellij.openapi.util.Disposer;
import com.intellij.openapi.vfs.VirtualFile;
import com.intellij.openapi.vfs.LocalFileSystem;
import com.intellij.openapi.wm.ToolWindow;
import com.intellij.openapi.wm.ToolWindowFactory;
import com.intellij.ui.content.ContentFactory;
import org.jetbrains.annotations.NotNull;

import javax.swing.*;
import java.awt.*;
import java.awt.event.KeyEvent;
import java.awt.event.FocusAdapter;
import java.awt.event.FocusEvent;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashSet;
import java.util.Set;
import java.util.Map;
import java.util.WeakHashMap;
import java.util.Collections;

public final class TypistToolWindow implements ToolWindowFactory, DumbAware {
    private static final Map<Project, Session> SESSIONS = new WeakHashMap<>();

    public static final class Startup implements StartupActivity, DumbAware {
        @Override
        public void runActivity(@NotNull Project project) {
            ToolWindowManager.getInstance(project).invokeLater(() -> {
                Session session = getSession(project);
                if (session == null) return;
                ToolWindow window = ToolWindowManager.getInstance(project).getToolWindow("代码补全");
                if (window != null && window.isVisible()) window.hide(null);
                session.log.event("panel.startup_hidden");
            });
        }
    }

    @Override
    public void createToolWindowContent(@NotNull Project project, @NotNull ToolWindow toolWindow) {
        Session session = getSession(project);
        toolWindow.getContentManager().addContent(
                ContentFactory.getInstance().createContent(session.panel, "", false));
    }

    public static final class BindAction extends DumbAwareAction {
        @Override
        public void actionPerformed(@NotNull AnActionEvent event) {
            Session session = getSession(event.getProject());
            if (session != null) {
                session.bind();
                if (session.editor != null) session.toggle();
            }
        }
    }

    public static final class ToggleAction extends DumbAwareAction {
        @Override
        public void actionPerformed(@NotNull AnActionEvent event) {
            Session session = getSession(event.getProject());
            if (session == null) return;
            if (session.running) session.halt("已暂停");
            else {
                session.toggle();
            }
        }
    }

    public static final class RestoreAction extends DumbAwareAction {
        @Override
        public void actionPerformed(@NotNull AnActionEvent event) {
            Session session = getSession(event.getProject());
            if (session != null) {
                session.restoreOriginal();
            }
        }
    }

    private static Session getSession(Project project) {
        if (project == null || project.isDisposed()) return null;
        Session session = SESSIONS.get(project);
        if (session == null) {
            session = new Session(project);
            SESSIONS.put(project, session);
            Disposer.register(project, session::close);
        }
        return session;
    }

    static final class Session {
        final JPanel panel = new JPanel(new BorderLayout(8, 8));
        private final JLabel reference = new JLabel("尚未导入参考文件");
        private final JTextArea status = new JTextArea("请导入确认无误的 UTF-8 代码文件");
        private final JButton toggle = new JButton("开始");
        private final Project project;
        private final Path snapshotPath;
        private final DiagnosticLog log;
        private String lastFailureSnapshot;
        private String lastFailureState;
        private long lastFailureStamp = Long.MIN_VALUE;
        private int lastFailureCaret = -1;
        private Document lastFailureDocument;
        private final Map<Document, ReferenceTracker> trackers = Collections.synchronizedMap(new WeakHashMap<>());
        private final java.util.Properties prefs = new java.util.Properties();
        private Chinese.Word word;
        private int typed, anchor;
        private long stamp;
        private com.intellij.openapi.editor.Inlay<?> inline;
        private boolean enabled(String key) {
            return Boolean.parseBoolean(prefs.getProperty(key, key.equals("candidates") ? "false" : "true"));
        }
        private void settings() {
            halt("已暂停");
            JPanel box = new JPanel(new GridLayout(0,1));
            String[] keys = {"pinyin","smart","preview","candidates"};
            String[] titles = {"模拟拼音输入","按词组输入","行内拼音预览","显示同音候选词"};
            JCheckBox[] checks = new JCheckBox[keys.length];
            for (int i=0; i<keys.length; i++) box.add(checks[i]=new JCheckBox(titles[i],enabled(keys[i])));
            box.add(new JLabel("每行一个词，例如 重庆=chongqing"));
            JTextArea area = new JTextArea(6,32);
            prefs.stringPropertyNames().stream().filter(k->k.matches("\\p{IsHan}+")).sorted()
                .forEach(k->area.append(k+"="+prefs.getProperty(k)+"\n"));
            JPanel body = new JPanel(new BorderLayout());
            body.add(box,BorderLayout.NORTH);
            body.add(new JScrollPane(area),BorderLayout.CENTER);
            if (JOptionPane.showConfirmDialog(panel,body,"中文输入设置",JOptionPane.OK_CANCEL_OPTION)
                    != JOptionPane.OK_OPTION) return;
            var next = new java.util.Properties();
            for (int i=0; i<keys.length; i++) next.setProperty(keys[i],Boolean.toString(checks[i].isSelected()));
            for (String line : area.getText().split("\\R")) {
                if (line.isBlank()) continue;
                if (!line.trim().matches("\\p{IsHan}{1,16}=[a-z]{1,96}")) {
                    JOptionPane.showMessageDialog(panel,"格式错误，词库未保存："+line); return;
                }
                String[] entry=line.trim().split("=");
                next.setProperty(entry[0],entry[1]);
            }
            try {
                Files.createDirectories(snapshotPath.getParent());
                try (var out=Files.newBufferedWriter(snapshotPath.resolveSibling("pinyin.properties"))) {
                    next.store(out,"Code Typist");
                }
                prefs.clear(); prefs.putAll(next);
            } catch(IOException ex) { setStatus("设置保存失败："+ex.getMessage()); }
        }
        private Popup candidates;
        private void clearInline() {
            if (candidates != null) { candidates.hide(); candidates=null; }
            if (inline != null && inline.isValid()) Disposer.dispose(inline);
            inline = null;
        }
        private void cancelWord() {
            word = null;
            typed = 0;
            clearInline();
        }
        private void renderWord() {
            clearInline();
            boolean ready = typed == word.py().length();
            String py = word.py().substring(0,typed);
            String text = enabled("preview") ? py : "";
            if (ready && enabled("candidates") && editor.getContentComponent().isShowing()) {
                JComponent owner=editor.getContentComponent();
                Point pos=editor.offsetToXY(anchor);
                SwingUtilities.convertPointToScreen(pos,owner);
                JLabel label=new JLabel(Chinese.choices(word,prefs));
                label.setOpaque(true);
                label.setBorder(BorderFactory.createCompoundBorder(
                        BorderFactory.createLineBorder(label.getForeground()),BorderFactory.createEmptyBorder(5,8,5,8)));
                Rectangle screen=owner.getGraphicsConfiguration().getBounds();
                Dimension size=label.getPreferredSize();
                int x=Math.max(screen.x, Math.min(pos.x,screen.x+screen.width-size.width));
                int y=pos.y+editor.getLineHeight()+2;
                if (y+size.height>screen.y+screen.height) y=pos.y-size.height-2;
                candidates=PopupFactory.getSharedInstance().getPopup(owner,label,x,y);
                candidates.show();
            }
            status.setText("拼音 " + py + (ready ? "  按空格确认" : ""));
            if (text.isEmpty()) return;
            inline = editor.getInlayModel().addInlineElement(anchor,true,
                new com.intellij.openapi.editor.EditorCustomElementRenderer() {
                    private final Font font = editor.getColorsScheme().getFont(
                        com.intellij.openapi.editor.colors.EditorFontType.PLAIN);
                    @Override public int calcWidthInPixels(com.intellij.openapi.editor.Inlay inlay) {
                        return Math.max(1,editor.getContentComponent().getFontMetrics(font).stringWidth(text)+2);
                    }
                    @Override public void paint(com.intellij.openapi.editor.Inlay inlay, Graphics g,
                            Rectangle rect, com.intellij.openapi.editor.markup.TextAttributes attrs) {
                        Graphics copy=g.create();
                        try {
                            copy.setFont(font);
                            copy.setColor(editor.getColorsScheme().getDefaultForeground());
                            copy.drawString(text,rect.x,rect.y+editor.getAscent());
                            copy.drawLine(rect.x,rect.y+rect.height-2,rect.x+rect.width-2,rect.y+rect.height-2);
                        } finally { copy.dispose(); }
                    }
                });
        }
        private final Set<Integer> held = new HashSet<>();
        private final KeyEventDispatcher dispatcher = this::onKey;
        private final com.intellij.openapi.editor.event.CaretListener caretListener =
                new com.intellij.openapi.editor.event.CaretListener() {
                    @Override
                    public void caretPositionChanged(@NotNull com.intellij.openapi.editor.event.CaretEvent event) {
                        if (!closed && word != null && event.getEditor().getCaretModel().getOffset()!=anchor) {
                            cancelWord();
                            setStatus("已取消拼音");
                        }
                        if (!closed) log.event("caret.changed", "state", diagnosticState());
                    }
                };
        private final FocusAdapter focusListener = new FocusAdapter() {
            @Override
            public void focusLost(FocusEvent event) {
                if (running) halt("编辑器失去焦点，已暂停");
            }
        };
        private Editor editor;
        private Document document;
        private String source;
        private ReferenceTracker.Plan planned;
        private boolean running;
        private boolean ownEdit;
        private boolean closed;
        private final DocumentListener listener = new DocumentListener() {
            @Override
            public void beforeDocumentChange(@NotNull DocumentEvent event) {
                if (closed || source == null || trackers.containsKey(event.getDocument())) return;
                Path path = trackingPath(event.getDocument());
                if (path != null && Files.exists(path)) restoreTracker(event.getDocument());
            }

            @Override
            public void documentChanged(@NotNull DocumentEvent event) {
                if (closed) return;
                ReferenceTracker tracker = trackers.get(event.getDocument());
                if (tracker == null) return;
                ReferenceTracker.Plan insertion = event.getDocument() == document ? planned : null;
                if (insertion != null) planned = null;
                long started = System.nanoTime();
                log.event("document.change", "file", fileId(event.getDocument()), "offset", event.getOffset(),
                        "removedLength", event.getOldLength(), "insertedLength", event.getNewLength(),
                        "ownEdit", ownEdit, "planned", insertion != null, "stamp", event.getDocument().getModificationStamp(),
                        "before", tracker.diagnostic(event.getOffset()));
                try {
                    tracker.replace(event.getOffset(), event.getOldFragment().toString(),
                            event.getNewFragment().toString(), insertion);
                    persist(event.getDocument(), tracker);
                    log.event("document.applied", "file", fileId(event.getDocument()),
                            "after", tracker.diagnostic(event.getOffset() + event.getNewLength()),
                            "elapsedMicros", (System.nanoTime() - started) / 1000);
                } catch (IllegalStateException ex) {
                    log.error("document.desync", ex);
                    captureFailure(event.getDocument(), tracker, event.getOffset());
                    trackers.remove(event.getDocument());
                    SwingUtilities.invokeLater(() -> {
                        if (!closed) halt("文档跟踪失步，已暂停；请重新开始以核对当前内容");
                    });
                    return;
                }
                if (!ownEdit && running && event.getDocument()==document && (word != null ||
                        (event.getNewLength()>0 && !com.intellij.openapi.command.undo.UndoManager.getInstance(project).isUndoInProgress()
                        && !com.intellij.openapi.command.undo.UndoManager.getInstance(project).isRedoInProgress()))) {
                    halt("检测到外部输入，已暂停。请检查内容并使用英文输入法");
                }
                if (!ownEdit) SwingUtilities.invokeLater(() -> {
                    if (!closed) refresh();
                });
            }
        };

        Session(Project project) {
            this.project = project;
            snapshotPath = Path.of(PathManager.getConfigPath(), "code-typist",
                    project.getLocationHash(), "reference.txt");
            log = new DiagnosticLog(snapshotPath.getParent().resolve("diagnostics"));
            log.event("session.start", "pluginVersion", "0.8.0",
                    "ide", com.intellij.openapi.application.ApplicationInfo.getInstance().getFullVersion(),
                    "build", com.intellij.openapi.application.ApplicationInfo.getInstance().getBuild().asString(),
                    "java", System.getProperty("java.version"), "os", System.getProperty("os.name"),
                    "project", DiagnosticLog.hash(project.getLocationHash()));
            Path config = snapshotPath.resolveSibling("pinyin.properties");
            if (Files.exists(config)) {
                try (var in=Files.newBufferedReader(config)) { prefs.load(in); }
                catch(IOException | IllegalArgumentException ex) { prefs.clear(); log.error("settings.read",ex); }
            }
            JPanel controls = new JPanel(new GridLayout(0, 1, 0, 6));
            JButton importButton = new JButton("导入参考文件");
            JButton importOpenButton = new JButton("从已打开文件导入");
            JButton forgetButton = new JButton("清除参考文件");
            JButton bindButton = new JButton("跟踪当前文件");
            JButton stopButton = new JButton("暂停");
            JButton restoreButton = new JButton("恢复完整原稿");
            JButton shortcutsButton = new JButton("自定义快捷键");
            JButton logsButton = new JButton("打开日志目录");
            JButton exportButton = new JButton("导出诊断包");
            logsButton.addActionListener(e -> {
                try {
                    Files.createDirectories(log.folder);
                    Desktop.getDesktop().open(log.folder.toFile());
                } catch (Exception ex) { log.error("logs.open_failed", ex); setStatus("无法打开日志目录：" + ex.getMessage()); }
            });
            exportButton.addActionListener(e -> exportDiagnostics());
            exportButton.setToolTipText("可选择包含原稿、当前内容及最近定位失败快照；发送前请检查敏感代码");
            shortcutsButton.addActionListener(e -> {
                halt("已暂停");
                ShowSettingsUtil.getInstance().showSettingsDialog(project,
                        configurable -> configurable instanceof SearchableConfigurable
                                && "preferences.keymap".equals(((SearchableConfigurable) configurable).getId()),
                        null);
            });
            importButton.addActionListener(e -> importFile());
            importOpenButton.addActionListener(e -> importOpenFile());
            forgetButton.addActionListener(e -> forget());
            bindButton.addActionListener(e -> bind());
            toggle.addActionListener(e -> toggle());
            stopButton.addActionListener(e -> halt("已暂停"));
            restoreButton.addActionListener(e -> restoreOriginal());
            restoreButton.setToolTipText("将当前已跟踪文件恢复为导入时的完整原稿，可撤销");
            controls.add(importButton);
            controls.add(importOpenButton);
            controls.add(forgetButton);
            controls.add(bindButton);
            controls.add(toggle);
            controls.add(stopButton);
            controls.add(restoreButton);
            JButton chinese = new JButton("中文输入设置与词库");
            chinese.addActionListener(e -> settings());
            controls.add(chinese);
            controls.add(shortcutsButton);
            controls.add(logsButton);
            controls.add(exportButton);
            panel.setBorder(BorderFactory.createEmptyBorder(10, 10, 10, 10));
            panel.add(reference, BorderLayout.NORTH);
            JPanel controlBody = new JPanel(new BorderLayout());
            controlBody.add(controls, BorderLayout.NORTH);
            panel.add(new JScrollPane(controlBody), BorderLayout.CENTER);
            status.setEditable(false);
            status.setOpaque(false);
            status.setLineWrap(true);
            status.setWrapStyleWord(true);
            status.setRows(3);
            panel.add(status, BorderLayout.SOUTH);
            panel.setPreferredSize(new Dimension(280, 310));
            KeyboardFocusManager.getCurrentKeyboardFocusManager().addKeyEventDispatcher(dispatcher);
            EditorFactory.getInstance().getEventMulticaster().addDocumentListener(listener, project);
            try {
                if (Files.exists(snapshotPath)) {
                    source = Files.readString(snapshotPath, StandardCharsets.UTF_8);
                    reference.setText("已恢复保存的参考文件");
                    setStatus("参考文件已恢复");
                    log.event("reference.loaded", "length", source.length(), "hash", DiagnosticLog.hash(source));
                }
            } catch (IOException ex) {
                log.error("reference.load_failed", ex);
                setStatus("无法恢复参考文件：" + ex.getMessage());
            }
            refresh();
        }

        private void importFile() {
            halt("已暂停");
            JFileChooser chooser = new JFileChooser();
            if (chooser.showOpenDialog(panel) != JFileChooser.APPROVE_OPTION) return;
            Path path = chooser.getSelectedFile().toPath();
            try {
                saveReference(Files.readString(path, StandardCharsets.UTF_8),
                        path.getFileName().toString(), path.toString());
                VirtualFile file = LocalFileSystem.getInstance().refreshAndFindFileByIoFile(path.toFile());
                Document imported = ReadAction.compute(() -> file == null || !file.isValid()
                        ? null : FileDocumentManager.getInstance().getDocument(file));
                if (imported != null) restoreTracker(imported);
            } catch (IOException ex) {
                log.error("reference.import_failed", ex);
                setStatus("无法读取文件：" + ex.getMessage());
            }
        }

        private void importOpenFile() {
            halt("已暂停");
            FileEditorManager manager = FileEditorManager.getInstance(project);
            DefaultListModel<VirtualFile> model = new DefaultListModel<>();
            for (VirtualFile file : openTextFiles()) model.addElement(file);
            if (model.isEmpty()) {
                setStatus("没有已打开的文本文件");
                return;
            }
            JList<VirtualFile> files = new JList<>(model);
            files.setSelectionMode(ListSelectionModel.SINGLE_SELECTION);
            files.setCellRenderer((list, value, index, selected, focus) -> {
                JLabel label = (JLabel) new DefaultListCellRenderer()
                        .getListCellRendererComponent(list, value, index, selected, focus);
                label.setText(value.getPresentableUrl());
                return label;
            });
            VirtualFile[] selectedFiles = ReadAction.compute(manager::getSelectedFiles);
            files.setSelectedValue(selectedFiles.length > 0 && model.contains(selectedFiles[0])
                    ? selectedFiles[0] : model.get(0), true);
            JScrollPane scroll = new JScrollPane(files);
            scroll.setPreferredSize(new Dimension(540, 220));
            if (JOptionPane.showConfirmDialog(panel, scroll, "选择已打开的参考文件",
                    JOptionPane.OK_CANCEL_OPTION, JOptionPane.PLAIN_MESSAGE) != JOptionPane.OK_OPTION) return;
            if (closed || project.isDisposed()) return;
            importOpenDocument(files.getSelectedValue());
        }

        private VirtualFile[] openTextFiles() {
            return ReadAction.compute(() -> java.util.Arrays.stream(
                            FileEditorManager.getInstance(project).getOpenFiles())
                    .filter(file -> file.isValid()
                            && FileDocumentManager.getInstance().getDocument(file) != null)
                    .toArray(VirtualFile[]::new));
        }

        private record OpenDocument(Document document, String text, String name, String location) {}

        private void importOpenDocument(VirtualFile selected) {
            // A Swing callback does not imply read access. Do not hold the lock across the dialog or disk I/O.
            OpenDocument snapshot = ReadAction.compute(() -> {
                if (selected == null || !selected.isValid()) return null;
                Document target = FileDocumentManager.getInstance().getDocument(selected);
                return target == null ? null : new OpenDocument(
                        target, target.getText(), selected.getName(), selected.getPresentableUrl());
            });
            if (snapshot == null) {
                setStatus("所选文件已关闭或不是可读取的文本文件，请重新选择");
                return;
            }
            try {
                saveReference(snapshot.text(), snapshot.name(), snapshot.location());
                Document openDocument = snapshot.document();
                trackers.put(openDocument, new ReferenceTracker(source, snapshot.text()));
                persist(openDocument, trackers.get(openDocument));
                Editor current = selectedEditor();
                if (current != null && current.getDocument() == openDocument) bind();
                setStatus("参考快照已保存，正在跟踪文件变化");
            } catch (IOException ex) {
                log.error("reference.import_open_failed", ex);
                setStatus("无法保存参考文件：" + ex.getMessage());
            }
        }

        private void saveReference(String content, String name, String location) throws IOException {
            String loaded = content.replace("\r\n", "\n").replace("\r", "\n");
            Files.createDirectories(snapshotPath.getParent());
            Path temporary = Files.createTempFile(snapshotPath.getParent(), "reference-", ".tmp");
            try {
                Files.writeString(temporary, loaded, StandardCharsets.UTF_8);
                try {
                    Files.move(temporary, snapshotPath, java.nio.file.StandardCopyOption.REPLACE_EXISTING,
                            java.nio.file.StandardCopyOption.ATOMIC_MOVE);
                } catch (java.nio.file.AtomicMoveNotSupportedException ex) {
                    Files.move(temporary, snapshotPath, java.nio.file.StandardCopyOption.REPLACE_EXISTING);
                }
            } finally {
                Files.deleteIfExists(temporary);
            }
            source = loaded;
            lastFailureSnapshot = null;
            lastFailureState = null;
            lastFailureStamp = Long.MIN_VALUE;
            lastFailureDocument = null;
            log.event("reference.imported", "length", source.length(), "hash", DiagnosticLog.hash(source));
            detach();
            trackers.clear();
            clearTrackingFiles();
            reference.setText("参考文件：" + name);
            reference.setToolTipText(location);
            Editor current = selectedEditor();
            if (ReadAction.compute(() -> current != null && !current.isDisposed()
                    && !current.isViewer() && current.getDocument().isWritable())) bind();
            setStatus("参考快照已保存");
            refresh();
        }

        private void forget() {
            halt("已暂停");
            try {
                Files.deleteIfExists(snapshotPath);
                source = null;
                lastFailureSnapshot = null;
                lastFailureState = null;
                lastFailureDocument = null;
                log.event("reference.forgotten");
                detach();
                trackers.clear();
                clearTrackingFiles();
                reference.setText("尚未导入参考文件");
                setStatus("本地参考文件已清除");
                refresh();
            } catch (IOException ex) {
                log.error("reference.forget_failed", ex);
                setStatus("无法清除参考文件：" + ex.getMessage());
            }
        }

        private void bind() {
            log.event("bind.request");
            halt("已暂停");
            detach();
            if (source == null) {
                setStatus("请先导入参考文件");
                return;
            }
            Editor selected = selectedEditor();
            if (ReadAction.compute(() -> selected == null || selected.isDisposed()
                    || selected.isViewer() || !selected.getDocument().isWritable())) {
                setStatus("请在 PyCharm 中打开可写的代码文件");
                return;
            }
            editor = selected;
            document = selected.getDocument();
            log.event("bind.target", "file", fileId(document), "length", documentText(document).length());
            ReferenceTracker tracker = trackers.get(document);
            if (tracker == null || !tracker.text().equals(documentText(document))) {
                restoreTracker(document);
            }
            editor.getContentComponent().addFocusListener(focusListener);
            editor.getCaretModel().addCaretListener(caretListener);
            setStatus("正在跟踪文件变化");
            refresh();
        }

        private Path trackingPath(Document target) {
            String url = ReadAction.compute(() -> {
                VirtualFile file = FileDocumentManager.getInstance().getFile(target);
                return file == null ? null : file.getUrl();
            });
            if (url == null) return null;
            String key = java.util.UUID.nameUUIDFromBytes(url.getBytes(StandardCharsets.UTF_8)).toString();
            return snapshotPath.getParent().resolve("tracking").resolve(key + ".bin");
        }

        private Editor selectedEditor() {
            return ReadAction.compute(() -> FileEditorManager.getInstance(project).getSelectedTextEditor());
        }

        private static String documentText(Document target) {
            return ReadAction.compute(target::getText);
        }

        private void restoreTracker(Document target) {
            Path path = trackingPath(target);
            String text = documentText(target);
            ReferenceTracker tracker = null;
            boolean saved = path != null && Files.exists(path);
            try {
                if (saved) tracker = ReferenceTracker.load(path, source, text,
                        reason -> log.event("tracking.load_reason", "file", fileId(target), "reason", reason));
            } catch (IOException ex) {
                log.error("tracking.load_failed", ex);
                setStatus("位置记录读取失败，将重新核对内容：" + ex.getMessage());
            }
            log.event("tracking.load", "file", fileId(target), "mode", tracker != null ? "saved_mapping"
                    : saved ? "rebuild_saved_mismatch_or_error" : "rebuild_no_saved_mapping",
                    "documentHash", DiagnosticLog.hash(text), "sourceHash", DiagnosticLog.hash(source));
            if (tracker == null) tracker = new ReferenceTracker(source, text);
            trackers.put(target, tracker);
            persist(target, tracker);
        }

        private void persist(Document target, ReferenceTracker tracker) {
            Path path = trackingPath(target);
            if (path == null) return;
            try {
                tracker.save(path);
                log.event("tracking.saved", "file", fileId(target), "length", tracker.text().length());
            } catch (IOException ex) {
                log.error("tracking.save_failed", ex);
                SwingUtilities.invokeLater(() -> {
                    if (!closed) halt("位置记录保存失败：" + ex.getMessage());
                });
            }
        }

        private void clearTrackingFiles() throws IOException {
            Path folder = snapshotPath.getParent().resolve("tracking");
            if (!Files.isDirectory(folder)) return;
            try (var files = Files.newDirectoryStream(folder, "*.bin")) {
                for (Path file : files) Files.delete(file);
            }
        }

        private void toggle() {
            log.event("toggle.request", "running", running);
            if (running) {
                halt("已暂停");
                return;
            }
            if (source == null) {
                setStatus("请先导入参考文件");
                return;
            }
            if (editor == null || editor.isDisposed()
                    || selectedEditor() != editor
                    || !trackers.containsKey(document)) bind();
            if (!valid()) return;
            running = true;
            log.event("takeover.started", "state", diagnosticState());
            held.clear();
            setStatus("使用英文输入法，拼音完整后按空格确认");
            refresh();
            editor.getContentComponent().requestFocusInWindow();
        }

        private boolean valid() {
            return ReadAction.compute(this::validUnderRead);
        }

        private boolean validUnderRead() {
            if (editor == null || editor.isDisposed() || document == null || !document.isWritable()) {
                halt("当前编辑器不可用或文件只读");
                return false;
            }
            if (FileEditorManager.getInstance(project).getSelectedTextEditor() != editor) {
                halt("已切换编辑器，接管已暂停");
                return false;
            }
            ReferenceTracker tracker = trackers.get(document);
            if (tracker == null || !tracker.text().equals(document.getText())) {
                halt("当前内容与跟踪记录不一致，接管已暂停");
                return false;
            }
            if (editor.getCaretModel().getCaretCount() != 1 || editor.getSelectionModel().hasSelection()) {
                log.event("step.blocked_selection", "state", diagnosticState());
                setStatus("当前存在选区或多个光标，未补入内容");
                return false;
            }
            return true;
        }

        private boolean onKey(KeyEvent event) {
            if (closed || !running || editor == null) return false;
            Component focus = KeyboardFocusManager.getCurrentKeyboardFocusManager().getFocusOwner();
            if (focus == null || !SwingUtilities.isDescendingFrom(focus, editor.getContentComponent())) {
                halt("编辑器失去焦点，已暂停");
                return false;
            }
            int key = event.getKeyCode();
            if (event.getID() == KeyEvent.KEY_RELEASED) held.remove(key);
            if (key == KeyEvent.VK_CONTROL || key == KeyEvent.VK_ALT
                    || key == KeyEvent.VK_SHIFT || key == KeyEvent.VK_META) return false;
            if (word != null && (key == KeyEvent.VK_BACK_SPACE ||
                    (key==KeyEvent.VK_Z && (event.isControlDown() || event.isMetaDown())))) {
                if (event.getID()==KeyEvent.KEY_PRESSED && held.add(key)) {
                    WriteIntentReadAction.run((Runnable) () -> {
                        if (key==KeyEvent.VK_Z || --typed==0) { cancelWord(); setStatus("已取消拼音"); }
                        else renderWord();
                    });
                }
                event.consume(); return true;
            }
            if (event.isControlDown() || event.isAltDown() || event.isMetaDown()) return false;
            if (key == KeyEvent.VK_ESCAPE) {
                halt("已暂停");
                return false;
            }
            if (event.getID() == KeyEvent.KEY_TYPED) {
                event.consume();
                return true;
            }
            boolean letter = key >= KeyEvent.VK_A && key <= KeyEvent.VK_Z;
            boolean blocked = letter || key == KeyEvent.VK_SPACE || key == KeyEvent.VK_TAB
                    || key == KeyEvent.VK_ENTER;
            if (!blocked) return false;
            event.consume();
            if (event.getID() == KeyEvent.KEY_PRESSED && held.add(key)) {
                if (letter) advance();
                else if (key == KeyEvent.VK_SPACE && word != null) confirm();
            }
            return true;
        }

        private void advance() {
            // Raw keyboard dispatch can run without write intent on newer IDEs.
            WriteIntentReadAction.run((Runnable) () -> advanceWithWriteIntent(false));
        }

        private void confirm() {
            WriteIntentReadAction.run((Runnable) () -> advanceWithWriteIntent(true));
        }

        private void restoreOriginal() {
            log.event("restore.request");
            halt("已暂停");
            if (source == null) {
                setStatus("请先导入完整原稿");
                return;
            }
            WriteIntentReadAction.run((Runnable) () -> {
                Editor current = selectedEditor();
                if (current == null || current.isDisposed() || current.isViewer()
                        || !current.getDocument().isWritable()) {
                    setStatus("请打开可写的已跟踪代码文件");
                    return;
                }
                Document target = current.getDocument();
                Path tracking = trackingPath(target);
                if (!trackers.containsKey(target) && (tracking == null || !Files.exists(tracking))) {
                    setStatus("当前文件尚未跟踪，未恢复；请先确认目标并跟踪当前文件");
                    return;
                }
                if (source.equals(target.getText())) {
                    setStatus("当前文件已是完整原稿，接管已暂停");
                    return;
                }
                int caret = Math.min(current.getCaretModel().getOffset(), source.length());
                ownEdit = true;
                planned = null;
                try {
                    WriteCommandAction.runWriteCommandAction(project, "恢复完整原稿", null, () -> {
                        target.setText(source);
                        current.getCaretModel().removeSecondaryCarets();
                        current.getSelectionModel().removeSelection();
                        current.getCaretModel().moveToOffset(caret);
                    });
                    if (!source.equals(target.getText())) {
                        setStatus("恢复后校验失败，请检查文件；可撤销本次操作");
                        return;
                    }
                    ReferenceTracker tracker = new ReferenceTracker(source, source);
                    trackers.put(target, tracker);
                    persist(target, tracker);
                    current.getScrollingModel().scrollToCaret(ScrollType.RELATIVE);
                    setStatus("已恢复完整原稿，接管已暂停；可撤销，文件未主动保存");
                    log.event("restore.success", "file", fileId(target), "length", source.length());
                    refresh();
                } catch (RuntimeException ex) {
                    log.error("restore.exception", ex);
                    setStatus("恢复失败，接管已暂停；请导出诊断包");
                } finally {
                    ownEdit = false;
                }
            });
        }

        private void advanceWithWriteIntent(boolean confirm) {
            if (!running || !valid()) return;
            ReferenceTracker tracker = trackers.get(document);
            int caret = editor.getCaretModel().getOffset();
            int target = caret;
            if (confirm && word == null) return;
            if (word != null) {
                if (stamp!=document.getModificationStamp() || anchor!=caret) {
                    halt("拼音位置变化，已暂停"); return;
                }
                if (!confirm) {
                    typed=Math.min(typed+1,word.py().length());
                    renderWord(); return;
                }
                if (typed<word.py().length()) return;
            }
            if (!tracker.uncertainAt(caret) && tracker.next(caret) == null) {
                int jump = tracker.nearest(caret);
                if (jump >= 0) target = jump;
            }
            final int at = target;
            ReferenceTracker.Plan first = tracker.next(at);
            if (!confirm && first!=null && enabled("pinyin") && first.content().matches("\\p{IsHan}")) {
                Chinese.Word match=Chinese.lookup(tracker.gap(at),prefs);
                if (match!=null) {
                    if (at!=caret) {
                        editor.getCaretModel().moveToOffset(at);
                        editor.getScrollingModel().scrollToCaret(ScrollType.RELATIVE);
                    }
                    anchor=at; stamp=document.getModificationStamp();
                    word=match; typed=1;
                    renderWord(); return;
                }
            }
            final ReferenceTracker.Plan plan = confirm && first!=null
                    ? new ReferenceTracker.Plan(at,first.referenceOffset(),word.text()) : first;
            cancelWord();
            log.event("step.plan", "state", diagnosticState(), "mapping", tracker.diagnostic(at),
                    "jumped", at != caret,
                    "referenceOffset", plan == null ? -1 : plan.referenceOffset(),
                    "insertedLength", plan == null ? 0 : plan.content().length());
            if (plan == null) {
                if (tracker.uncertainAt(at)) {
                    captureFailure(document,tracker,at);
                    halt("当前位置不确定，已暂停"); return;
                }
                setStatus("当前位置没有缺失代码，仍在接管");
                return;
            }
            String before = document.getText();
            String expected = before.substring(0, at) + plan.content() + before.substring(at);
            ownEdit = true;
            planned = plan;
            try {
                WriteCommandAction.runWriteCommandAction(project, "补入参考代码", null,
                        () -> {
                            editor.getCaretModel().moveToOffset(at);
                            document.insertString(at, plan.content());
                            if (document.getText().equals(expected) && tracker.text().equals(expected)) {
                                editor.getCaretModel().moveToOffset(at + plan.content().length());
                            }
                        });
                if (!document.getText().equals(expected) || !tracker.text().equals(expected)) {
                    captureFailure(document, tracker, at);
                    halt("写入后校验失败，请检查文件");
                } else {
                    log.event("step.success", "caret", at + plan.content().length(), "stamp", document.getModificationStamp());
                    editor.getScrollingModel().scrollToCaret(ScrollType.RELATIVE);
                    setStatus(at == caret ? "正在接管输入" : "已跳到最近的缺失位置，并补入缺失内容");
                    refresh();
                }
            } catch (RuntimeException ex) {
                log.error("step.exception", ex);
                captureFailure(document, tracker, caret);
                halt("补入失败，已暂停；请导出诊断包");
            } finally {
                planned = null;
                ownEdit = false;
            }
        }

        private void halt(String reason) {
            log.event("takeover.paused", "reason", reason, "wasRunning", running);
            cancelWord();
            running = false;
            held.clear();
            setStatus(reason);
            refresh();
        }

        private void setStatus(String message) {
            status.setText(message);
            log.event("status.changed", "message", message);
        }

        private void refresh() {
            toggle.setText(running ? "暂停" : "开始");
            toggle.setEnabled(source != null);
            status.setToolTipText(log.failure() == null ? "诊断日志：" + log.folder
                    : "日志写入失败：" + log.failure());
            if (source != null && editor != null && !editor.isDisposed()) {
                ReferenceTracker tracker = trackers.get(document);
                if (tracker != null) {
                    ReferenceTracker.Plan next = ReadAction.compute(
                            () -> tracker.next(editor.getCaretModel().getOffset()));
                    reference.setText(next == null ? "参考快照已载入" : "原稿位置：" + next.referenceOffset());
                }
            }
        }

        private void detach() {
            if (editor != null) {
                editor.getContentComponent().removeFocusListener(focusListener);
                if (!editor.isDisposed()) editor.getCaretModel().removeCaretListener(caretListener);
            }
            editor = null;
            document = null;
            planned = null;
        }

        private void close() {
            if (closed) return;
            closed = true;
            cancelWord();
            running = false;
            detach();
            trackers.clear();
            EditorFactory.getInstance().getEventMulticaster().removeDocumentListener(listener);
            SESSIONS.remove(project);
            KeyboardFocusManager.getCurrentKeyboardFocusManager().removeKeyEventDispatcher(dispatcher);
            log.close();
        }

        private String fileId(Document target) {
            Path path = trackingPath(target);
            return path == null ? "memory-" + System.identityHashCode(target) : path.getFileName().toString();
        }

        private Map<String, Object> diagnosticState() {
            return ReadAction.compute(() -> {
                Map<String, Object> result = new java.util.LinkedHashMap<>();
                result.put("running", running);
                result.put("message", status.getText());
                if (document != null) {
                    result.put("file", fileId(document));
                    result.put("stamp", document.getModificationStamp());
                    result.put("length", document.getTextLength());
                    result.put("writable", document.isWritable());
                }
                if (editor != null && !editor.isDisposed()) {
                    result.put("caret", editor.getCaretModel().getOffset());
                    result.put("caretCount", editor.getCaretModel().getCaretCount());
                    result.put("selectionStart", editor.getSelectionModel().getSelectionStart());
                    result.put("selectionEnd", editor.getSelectionModel().getSelectionEnd());
                    result.put("selectedEditor", selectedEditor() == editor);
                }
                return result;
            });
        }

        private void captureFailure(Document target, ReferenceTracker tracker, int caret) {
            if (target == lastFailureDocument && target.getModificationStamp() == lastFailureStamp
                    && caret == lastFailureCaret && lastFailureSnapshot != null) return;
            lastFailureStamp = target.getModificationStamp();
            lastFailureDocument = target;
            lastFailureCaret = caret;
            lastFailureState = DiagnosticLog.json(Map.of("time", java.time.Instant.now().toString(),
                    "state", diagnosticState(), "mapping", tracker.diagnostic(caret),
                    "actualDocument", documentText(target)));
            lastFailureSnapshot = tracker.diagnosticSnapshot();
            log.event("failure.captured", "file", fileId(target), "mapping", tracker.diagnostic(caret),
                    "documentHash", DiagnosticLog.hash(documentText(target)), "trackerHash", DiagnosticLog.hash(tracker.text()));
        }

        private void exportDiagnostics() {
            halt("已暂停");
            JCheckBox includeCode = new JCheckBox("包含原稿、当前代码及最近失败现场（可能含密钥，请检查后再发送）");
            if (JOptionPane.showConfirmDialog(panel, includeCode, "导出诊断包",
                    JOptionPane.OK_CANCEL_OPTION, JOptionPane.WARNING_MESSAGE) != JOptionPane.OK_OPTION) return;
            JFileChooser chooser = new JFileChooser();
            chooser.setSelectedFile(new java.io.File("CodeTypist-diagnostics-" + System.currentTimeMillis() + ".zip"));
            if (chooser.showSaveDialog(panel) != JFileChooser.APPROVE_OPTION) return;
            Path destination = chooser.getSelectedFile().toPath();
            if (Files.exists(destination) && JOptionPane.showConfirmDialog(panel, "文件已存在，是否覆盖？",
                    "确认覆盖", JOptionPane.YES_NO_OPTION) != JOptionPane.YES_OPTION) return;
            Map<String, String> entries = diagnosticEntries(includeCode.isSelected());
            log.event("export.request", "includeCode", includeCode.isSelected());
            log.export(destination, entries).whenComplete((path, error) -> SwingUtilities.invokeLater(() -> {
                if (!closed) setStatus(error == null ? "诊断包已导出：" + path : "导出失败：" + error.getMessage());
            }));
        }

        private Map<String, String> diagnosticEntries(boolean includeCode) {
            Map<String, String> entries = new java.util.LinkedHashMap<>();
            entries.put("state.json", DiagnosticLog.json(diagnosticState()));
            entries.put("environment.json", DiagnosticLog.json(Map.of(
                    "pluginVersion", "0.8.0",
                    "ide", com.intellij.openapi.application.ApplicationInfo.getInstance().getFullVersion(),
                    "build", com.intellij.openapi.application.ApplicationInfo.getInstance().getBuild().asString(),
                    "java", System.getProperty("java.version"), "os", System.getProperty("os.name"),
                    "sourceHash", source == null ? "" : DiagnosticLog.hash(source),
                    "documentHash", document == null ? "" : DiagnosticLog.hash(documentText(document)))));
            entries.put("README.txt", "Local Code Typist diagnostics. Code included: " + includeCode
                    + "\nOffsets are UTF-16. Logs contain metadata and exceptions, which may contain local paths."
                    + "\nReview for secrets before sharing. No files are uploaded automatically.");
            if (includeCode) {
                entries.put("reference.txt", source == null ? "" : source);
                if (document != null) entries.put("current.txt", documentText(document));
                ReferenceTracker tracker = document == null ? null : trackers.get(document);
                if (tracker != null) entries.put("tracking.json", tracker.diagnosticSnapshot());
                if (lastFailureSnapshot != null) entries.put("last-failure-tracking.json", lastFailureSnapshot);
                if (lastFailureState != null) entries.put("last-failure-state.json", lastFailureState);
            }
            return entries;
        }

    }
}
