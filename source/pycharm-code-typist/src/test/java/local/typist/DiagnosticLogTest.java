package local.typist;

import java.nio.file.*;
import java.util.Map;
import java.util.zip.ZipFile;

public final class DiagnosticLogTest {
    private static int checks;
    private static void check(boolean value) { if (!value) throw new AssertionError("Check " + checks); checks++; }

    public static void main(String[] args) throws Exception {
        Path folder = Files.createTempDirectory("typist-diagnostics-test");
        DiagnosticLog log = new DiagnosticLog(folder.resolve("logs"), 1024);
        for (int i = 0; i < 90; i++) log.event("test", "index", i, "detail", "line\n\"quote\"\t\\");
        log.flush();
        try (var files = Files.list(log.folder)) {
            var paths = files.toList();
            check(paths.size() == 4);
            for (Path file : paths) check(Files.size(file) <= 1024);
        }
        check(Files.readString(log.folder.resolve("events.jsonl")).contains("\\n\\\"quote\\\"\\t\\\\"));
        check(!Files.readString(log.folder.resolve("events.jsonl")).contains("original-secret"));
        Path archive = folder.resolve("report.zip");
        log.export(archive, Map.of("reference.txt", "original-secret")).get();
        try (ZipFile zip = new ZipFile(archive.toFile())) {
            check(zip.getEntry("logs/events.jsonl") != null);
            check(new String(zip.getInputStream(zip.getEntry("reference.txt")).readAllBytes(),
                    java.nio.charset.StandardCharsets.UTF_8).equals("original-secret"));
        }
        log.export(folder.resolve("metadata.zip"), Map.of("state.json", "{}")).get();
        try (ZipFile zip = new ZipFile(folder.resolve("metadata.zip").toFile())) {
            check(zip.getEntry("reference.txt") == null);
        }
        ReferenceTracker tracker = new ReferenceTracker("aaaa", "aa");
        check(tracker.diagnostic(1).get("reason").equals("both_anchors_unknown"));
        check(tracker.diagnostic(-1).get("reason").equals("caret_out_of_range"));
        tracker = new ReferenceTracker("abcdef", "abcdef");
        tracker.replace(2, "cd", "");
        check(tracker.diagnostic(2).get("reason").equals("ready"));
        check(tracker.diagnostic(1).get("reason").equals("no_gap"));
        check(tracker.diagnosticSnapshot().contains("\"origins\":[0, 1, 4, 5]"));
        check(DiagnosticLog.json("\ud800").equals("\"\\ud800\""));
        log.close();
        Path blocked = folder.resolve("not-a-directory");
        Files.writeString(blocked, "file");
        DiagnosticLog failing = new DiagnosticLog(blocked);
        failing.event("disk.failure");
        failing.flush();
        check(failing.failure() != null);
        failing.close();
        System.out.println("PASSED " + checks + " diagnostic checks; " + folder);
    }
}
