package local.typist.testing;

import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.application.ApplicationStarter;
import com.intellij.openapi.application.ReadAction;
import com.intellij.openapi.application.TransactionGuard;
import com.intellij.openapi.application.TransactionGuardImpl;
import com.intellij.openapi.application.WriteIntentReadAction;
import com.intellij.openapi.command.WriteCommandAction;
import com.intellij.openapi.command.undo.UndoManager;
import com.intellij.openapi.actionSystem.ActionManager;
import com.intellij.openapi.actionSystem.KeyboardShortcut;
import com.intellij.openapi.keymap.KeymapManager;
import com.intellij.openapi.editor.Document;
import com.intellij.openapi.editor.Editor;
import com.intellij.openapi.fileEditor.FileDocumentManager;
import com.intellij.openapi.fileEditor.FileEditorManager;
import com.intellij.openapi.fileEditor.OpenFileDescriptor;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.project.ProjectManager;
import com.intellij.openapi.project.ex.ProjectManagerEx;
import com.intellij.ide.impl.OpenProjectTask;
import com.intellij.openapi.vfs.LocalFileSystem;
import com.intellij.openapi.vfs.VirtualFile;

import javax.swing.SwingUtilities;
import javax.swing.KeyStroke;
import java.lang.reflect.Constructor;
import java.lang.reflect.Field;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

/** Test-only starter, never included in the distributed plugin. */
public final class ThreadingSmoke implements ApplicationStarter {
    private static final String ORIGINAL = "def sample():\n    return \"hello\"\n";
    private static final String REFERENCE = ORIGINAL + "# 获取 unsaved reference\n";
    private static final Path ROOT = Path.of(System.getProperty("typist.test.root"));
    private static final StringBuilder REPORT = new StringBuilder();
    private static int checks;

    public String getCommandName() { return "code-typist-threading-test"; }
    @Override public boolean isHeadless() { return true; }
    @Override public int getRequiredModality() { return NOT_IN_EDT; }

    @Override public void main(List<String> args) {
        try {
            Files.createDirectories(ROOT.resolve("project"));
            Path filePath = ROOT.resolve("project/sample.txt");
            Files.writeString(filePath, ORIGINAL);
            Project project = ProjectManagerEx.getInstanceEx().openProject(
                    ROOT.resolve("project"), OpenProjectTask.build().asNewProject()
                            .withProjectName("TypistThreading"));
            if (project == null) throw new AssertionError("Project creation failed");
            VirtualFile file = LocalFileSystem.getInstance().refreshAndFindFileByIoFile(filePath.toFile());
            if (file == null) throw new AssertionError("Virtual file not found");
            SwingUtilities.invokeLater(() -> ((TransactionGuardImpl) TransactionGuard.getInstance()).performUserActivity(() -> {
                try {
                    runOnEdt(project, file);
                    finish(null);
                } catch (Throwable error) {
                    finish(error);
                }
            }));
        } catch (Throwable error) {
            finish(error);
        }
    }

    private static void runOnEdt(Project project, VirtualFile file) throws Exception {
        check(java.util.Arrays.asList(ProjectManager.getInstance().getOpenProjects()).contains(project),
                "test project is registered for native undo");
        boolean initiallyLocked = ApplicationManager.getApplication().isReadAccessAllowed();
        REPORT.append("Raw Swing EDT read access: ").append(initiallyLocked).append('\n');
        if (Boolean.getBoolean("typist.test.requireUnlocked")) {
            check(!initiallyLocked, "new IDE callback starts without a read lock");
        }
        check(ActionManager.getInstance().getAction("local.code.typist.Restore") != null,
                "restore action is registered from the packaged plugin");
        REPORT.append(KeymapManager.getInstance().getActiveKeymap().getName()).append(java.util.Arrays.toString(KeymapManager.getInstance().getActiveKeymap().getShortcuts("local.code.typist.Restore"))).append("\n");
        check(java.util.Arrays.asList(KeymapManager.getInstance().getActiveKeymap()
                .getShortcuts("local.code.typist.Restore"))
                .contains(new KeyboardShortcut(KeyStroke.getKeyStroke(System.getProperty("os.name").startsWith("Mac") ? "meta alt SLASH" : "control alt SLASH"), null)),
                "restore default shortcut matches platform keymap");
        Editor editor = WriteIntentReadAction.compute((com.intellij.openapi.util.Computable<Editor>) () ->
                FileEditorManager.getInstance(project).openTextEditor(new OpenFileDescriptor(project, file), false));
        check(editor != null, "real editor opened");
        WriteIntentReadAction.run((Runnable) () -> UndoManager.getInstance(project));
        Document document = ReadAction.compute(() -> FileDocumentManager.getInstance().getDocument(file));
        WriteIntentReadAction.run((Runnable) () -> WriteCommandAction.runWriteCommandAction(project,
                () -> document.setText(REFERENCE)));

        Method getSession = Class.forName("local.typist.TypistToolWindow")
                .getDeclaredMethod("getSession", Project.class);
        getSession.setAccessible(true);
        Object session = getSession.invoke(null, project);
        if (Boolean.getBoolean("typist.test.legacyImportProbe")) {
            call(session, "importOpenFile");
            throw new AssertionError("Legacy import unexpectedly returned without opening a dialog");
        }
        call(session, "restoreOriginal");
        check(REFERENCE.equals(ReadAction.compute(document::getText)), "restore without reference is a no-op");
        VirtualFile[] files = (VirtualFile[]) call(session, "openTextFiles");
        check(java.util.Arrays.asList(files).contains(file), "open-file list reads under lock");
        call(session, "importOpenDocument", new Class<?>[]{VirtualFile.class}, file);
        check(REFERENCE.equals(field(session, "source")), "imports unsaved editor text");
        Path snapshot = (Path) field(session, "snapshotPath");
        check(REFERENCE.equals(Files.readString(snapshot)), "reference persisted immediately");
        check(call(session, "valid").equals(true), "bound editor validation");

        int zh = REFERENCE.indexOf("获取");
        WriteIntentReadAction.run((Runnable) () -> WriteCommandAction.runWriteCommandAction(project, () -> {
            document.deleteString(zh,zh+2);
            editor.getCaretModel().moveToOffset(zh);
        }));
        call(session,"toggle");
        for(int n=0;n<4;n++) call(session,"advance");
        call(session,"confirm");
        check(!REFERENCE.equals(ReadAction.compute(document::getText)), "early space ignored");
        call(session,"advance");
        check(ReadAction.compute(document::getText).equals(REFERENCE.replace("获取","")), "preview never enters document");
        call(session,"confirm");
        check(REFERENCE.equals(ReadAction.compute(document::getText)), "space commits entire Chinese word");
        call(session,"toggle");
        int offset = REFERENCE.indexOf("hello");
        WriteIntentReadAction.run((Runnable) () -> WriteCommandAction.runWriteCommandAction(project, () -> {
            document.deleteString(offset, offset + 5);
            editor.getCaretModel().moveToOffset(offset);
        }));
        call(session, "refresh");
        call(session, "toggle");
        check(Boolean.TRUE.equals(field(session, "running")), "starts from unlocked Swing callback");
        for (int i = 0; i < 5; i++) call(session, "advance");
        check(REFERENCE.equals(ReadAction.compute(document::getText)), "restores gap through write commands");
        call(session, "advance");
        check(REFERENCE.equals(ReadAction.compute(document::getText)), "complete gap does not add characters");
        call(session, "toggle");
        check(Boolean.FALSE.equals(field(session, "running")), "pause works");

        WriteIntentReadAction.run((Runnable) () -> WriteCommandAction.runWriteCommandAction(project, () -> {
            document.insertString(offset, "\u2603");
            editor.getCaretModel().moveToOffset(offset + 1);
        }));
        call(session, "toggle");
        call(session, "advance");
        check(ReadAction.compute(document::getText).equals(
                REFERENCE.substring(0, offset) + "\u2603" + REFERENCE.substring(offset)),
                "uncertain mapping refuses insertion");
        check(field(session, "lastFailureSnapshot") != null, "uncertain mapping captures failure snapshot");
        @SuppressWarnings("unchecked")
        var metadata = (java.util.Map<String, String>) call(session, "diagnosticEntries",
                new Class<?>[]{boolean.class}, false);
        check(!metadata.containsKey("reference.txt") && !metadata.containsKey("last-failure-tracking.json"),
                "metadata export excludes source and failure contents");
        check(metadata.get("environment.json").contains("\"pluginVersion\":\"0.8.0\""),
                "export retains environment even after log rotation");
        @SuppressWarnings("unchecked")
        var full = (java.util.Map<String, String>) call(session, "diagnosticEntries",
                new Class<?>[]{boolean.class}, true);
        check(full.get("last-failure-state.json").contains("left_anchor_unknown"),
                "failure export includes exact ambiguity reason");
        check(full.get("reference.txt").equals(REFERENCE), "full export preserves original");
        Object logger = field(session, "log");
        call(logger, "flush");
        Path logFolder = (Path) field(logger, "folder");
        String journal = Files.readString(logFolder.resolve("events.jsonl"));
        check(journal.contains("step.plan") && journal.contains("document.change") && journal.contains("failure.captured"),
                "journal includes edits, plan and failure");
        check(!journal.contains(REFERENCE), "automatic journal omits source");
        call(session, "restoreOriginal");
        check(field(session, "lastFailureSnapshot") != null, "failure remains available after full restore");
        // Action handlers must not acquire/show the control panel even on refusals or restore.
        Class<?> outer = Class.forName("local.typist.TypistToolWindow");
        check(java.util.Arrays.stream(outer.getDeclaredMethods()).noneMatch(m -> m.getName().equals("showPanel")),
                "automatic panel helper has been removed");

        WriteIntentReadAction.run((Runnable) () -> WriteCommandAction.runWriteCommandAction(project, () -> {
            document.deleteString(offset, offset + 5);
            editor.getCaretModel().moveToOffset(offset);
        }));
        call(session, "close");
        Object restored = newSession(project);
        check(REFERENCE.equals(field(restored, "source")), "session reload retains original reference");
        call(restored, "bind");
        call(restored, "toggle");
        for (int i = 0; i < 5; i++) call(restored, "advance");
        check(REFERENCE.equals(ReadAction.compute(document::getText)), "saved tracking restores deleted text after reload");

        String damaged = "broken code\n    wrong level \"\n";
        WriteIntentReadAction.run((Runnable) () -> WriteCommandAction.runWriteCommandAction(project,
                () -> {
                    document.setText(damaged);
                    editor.getSelectionModel().setSelection(1, 5);
                }));
        call(restored, "restoreOriginal");
        check(REFERENCE.equals(ReadAction.compute(document::getText)), "whole restore replaces corruption despite selection");
        check(Boolean.FALSE.equals(field(restored, "running")), "whole restore pauses takeover");
        check(REFERENCE.equals(Files.readString(snapshot)), "whole restore never overwrites imported snapshot");
        WriteIntentReadAction.run((Runnable) () -> {
            var undo = UndoManager.getInstance(project);
            var fileEditor = FileEditorManager.getInstance(project).getSelectedEditor(file);
            check(undo.isUndoAvailable(fileEditor), "whole restore creates an undo entry");
            undo.undo(fileEditor);
            check(damaged.equals(document.getText()), "one undo returns entire pre-restore text");
            undo.redo(fileEditor);
            check(REFERENCE.equals(document.getText()), "redo restores the original again");
        });
        call(restored, "restoreOriginal");
        WriteIntentReadAction.run((Runnable) () -> {
            UndoManager.getInstance(project).undo(FileEditorManager.getInstance(project).getSelectedEditor(file));
            check(damaged.equals(document.getText()), "restoring identical content does not create another undo entry");
        });
        call(restored, "restoreOriginal");
        WriteIntentReadAction.run((Runnable) () -> WriteCommandAction.runWriteCommandAction(project, () -> {
            document.deleteString(offset, offset + 5);
            editor.getCaretModel().moveToOffset(offset);
        }));
        call(restored, "toggle");
        for (int i = 0; i < 5; i++) call(restored, "advance");
        check(REFERENCE.equals(ReadAction.compute(document::getText)), "typing still works after whole restore");
        WriteIntentReadAction.run((Runnable) () -> WriteCommandAction.runWriteCommandAction(project,
                () -> document.setText("")));
        call(restored, "close");
        restored = newSession(project);
        call(restored, "restoreOriginal");
        check(REFERENCE.equals(ReadAction.compute(document::getText)), "whole restore from empty file after session reload");
        WriteIntentReadAction.run((Runnable) () -> document.setReadOnly(true));
        call(restored, "restoreOriginal");
        check(REFERENCE.equals(ReadAction.compute(document::getText)), "read-only file is left untouched");
        WriteIntentReadAction.run((Runnable) () -> document.setReadOnly(false));
        Path otherPath = ROOT.resolve("project/unrelated.txt");
        Files.writeString(otherPath, "unrelated");
        VirtualFile otherFile = LocalFileSystem.getInstance().refreshAndFindFileByIoFile(otherPath.toFile());
        Editor otherEditor = WriteIntentReadAction.compute((com.intellij.openapi.util.Computable<Editor>) () ->
                FileEditorManager.getInstance(project).openTextEditor(new OpenFileDescriptor(project, otherFile), false));
        call(restored, "restoreOriginal");
        check("unrelated".equals(ReadAction.compute(() -> otherEditor.getDocument().getText())),
                "restore refuses an untracked active file");
        call(restored, "close");
        check(ORIGINAL.equals(Files.readString(ROOT.resolve("project/sample.txt"))),
                "import does not save over the original disk file");
    }

    private static Object newSession(Project project) throws Exception {
        Class<?> type = Class.forName("local.typist.TypistToolWindow$Session");
        Constructor<?> constructor = type.getDeclaredConstructor(Project.class);
        constructor.setAccessible(true);
        return constructor.newInstance(project);
    }

    private static Object call(Object target, String name) throws Exception {
        return call(target, name, new Class<?>[0]);
    }

    private static Object call(Object target, String name, Class<?>[] types, Object... args) throws Exception {
        Method method = target.getClass().getDeclaredMethod(name, types);
        method.setAccessible(true);
        try {
            return method.invoke(target, args);
        } catch (InvocationTargetException error) {
            throw new RuntimeException(name, error.getCause());
        }
    }

    private static Object field(Object target, String name) throws Exception {
        Field field = target.getClass().getDeclaredField(name);
        field.setAccessible(true);
        return field.get(target);
    }

    private static void check(boolean passed, String name) {
        if (!passed) throw new AssertionError(name);
        checks++;
        REPORT.append("PASS ").append(name).append('\n');
    }

    private static void finish(Throwable error) {
        try {
            if (error != null) {
                java.io.StringWriter trace = new java.io.StringWriter();
                error.printStackTrace(new java.io.PrintWriter(trace));
                REPORT.append(trace);
            }
            REPORT.append(error == null ? "PASSED " : "FAILED ").append(checks).append(" checks\n");
            Files.writeString(ROOT.resolve("result.txt"), REPORT);
            System.out.print(REPORT);
        } catch (Exception writeError) {
            writeError.printStackTrace();
        }
        System.exit(error == null ? 0 : 1);
    }
}
