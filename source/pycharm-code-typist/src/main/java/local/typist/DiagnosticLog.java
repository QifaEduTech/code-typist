package local.typist;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicLong;
import java.util.zip.*;

/** Bounded, local metadata journal. Source text is included only in an explicit export. */
final class DiagnosticLog implements AutoCloseable {
    final Path folder;
    private final long limit;
    private final String session = UUID.randomUUID().toString();
    private final AtomicLong sequence = new AtomicLong();
    private final AtomicLong dropped = new AtomicLong();
    private final ThreadPoolExecutor writer;
    private volatile String failure;

    DiagnosticLog(Path folder) { this(folder, 2 * 1024 * 1024); }

    DiagnosticLog(Path folder, long limit) {
        this.folder = folder;
        this.limit = limit;
        writer = new ThreadPoolExecutor(1, 1, 0, TimeUnit.SECONDS, new ArrayBlockingQueue<>(1024), task -> {
            Thread thread = new Thread(task, "CodeTypist-diagnostics");
            thread.setDaemon(true);
            return thread;
        }, new ThreadPoolExecutor.AbortPolicy());
    }

    String failure() { return failure; }

    void event(String name, Object... fields) {
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("time", Instant.now().toString());
        row.put("session", session);
        row.put("sequence", sequence.incrementAndGet());
        row.put("event", name);
        row.put("thread", Thread.currentThread().getName());
        for (int i = 0; i + 1 < fields.length; i += 2) row.put(fields[i].toString(), fields[i + 1]);
        String line = json(row);
        if (line.length() > 32768) {
            row.put("detailsOmitted", true);
            row.keySet().removeIf(key -> !Set.of("time", "session", "sequence", "event", "thread", "detailsOmitted").contains(key));
            line = json(row);
        }
        final String record = line + "\n";
        try {
            writer.execute(() -> {
                try {
                    long lost = dropped.getAndSet(0);
                    if (lost > 0) append(json(Map.of("event", "log.dropped", "count", lost)) + "\n");
                    append(record);
                } catch (Exception ex) { failure = ex.toString(); }
            });
        } catch (RejectedExecutionException ex) { dropped.incrementAndGet(); }
    }

    void error(String name, Throwable error) {
        StringWriter trace = new StringWriter();
        error.printStackTrace(new PrintWriter(trace));
        event(name, "exception", trace.toString());
    }

    private void append(String record) throws IOException {
        Files.createDirectories(folder);
        Path current = folder.resolve("events.jsonl");
        byte[] bytes = record.getBytes(StandardCharsets.UTF_8);
        if (Files.exists(current) && Files.size(current) + bytes.length > limit) {
            Files.deleteIfExists(folder.resolve("events.3.jsonl"));
            for (int i = 2; i >= 0; i--) {
                Path old = folder.resolve(i == 0 ? "events.jsonl" : "events." + i + ".jsonl");
                if (Files.exists(old)) Files.move(old, folder.resolve("events." + (i + 1) + ".jsonl"),
                        StandardCopyOption.REPLACE_EXISTING);
            }
        }
        Files.write(current, bytes, StandardOpenOption.CREATE, StandardOpenOption.APPEND);
    }

    CompletableFuture<Path> export(Path destination, Map<String, String> entries) {
        CompletableFuture<Path> result = new CompletableFuture<>();
        try {
            writer.execute(() -> {
                Path temporary = null;
                try {
                    temporary = Files.createTempFile(destination.toAbsolutePath().getParent(), "typist-report-", ".tmp");
                    try (ZipOutputStream zip = new ZipOutputStream(Files.newOutputStream(temporary))) {
                        for (var entry : entries.entrySet()) add(zip, entry.getKey(), entry.getValue().getBytes(StandardCharsets.UTF_8));
                        for (int i = 0; i <= 3; i++) {
                            String name = i == 0 ? "events.jsonl" : "events." + i + ".jsonl";
                            Path file = folder.resolve(name);
                            if (Files.exists(file)) add(zip, "logs/" + name, Files.readAllBytes(file));
                        }
                        add(zip, "logging-health.json", json(Map.of("dropped", dropped.get(),
                                "failure", failure == null ? "" : failure)).getBytes(StandardCharsets.UTF_8));
                    }
                    Files.move(temporary, destination, StandardCopyOption.REPLACE_EXISTING);
                    result.complete(destination);
                } catch (Exception ex) { error("export.failed", ex); result.completeExceptionally(ex); }
                finally {
                    if (temporary != null) try { Files.deleteIfExists(temporary); } catch (IOException ignored) { }
                }
            });
        } catch (RejectedExecutionException ex) { result.completeExceptionally(ex); }
        return result;
    }

    private static void add(ZipOutputStream zip, String name, byte[] content) throws IOException {
        zip.putNextEntry(new ZipEntry(name));
        zip.write(content);
        zip.closeEntry();
    }

    static String hash(String text) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(text.getBytes(StandardCharsets.UTF_8)));
        } catch (java.security.NoSuchAlgorithmException impossible) { throw new AssertionError(impossible); }
    }

    static String json(Object value) {
        if (value == null) return "null";
        if (value instanceof Number || value instanceof Boolean) return value.toString();
        if (value instanceof Map<?, ?> map) {
            StringJoiner parts = new StringJoiner(",", "{", "}");
            map.forEach((key, item) -> parts.add(json(key.toString()) + ":" + json(item)));
            return parts.toString();
        }
        if (value instanceof Iterable<?> items) {
            StringJoiner parts = new StringJoiner(",", "[", "]");
            items.forEach(item -> parts.add(json(item)));
            return parts.toString();
        }
        if (value instanceof int[] items) return Arrays.toString(items);
        StringBuilder out = new StringBuilder("\"");
        for (char c : value.toString().toCharArray()) {
            switch (c) {
                case '"' -> out.append("\\\"");
                case '\\' -> out.append("\\\\");
                case '\n' -> out.append("\\n");
                case '\r' -> out.append("\\r");
                case '\t' -> out.append("\\t");
                default -> {
                    if (c < 32 || Character.isSurrogate(c)) out.append(String.format("\\u%04x", (int) c));
                    else out.append(c);
                }
            }
        }
        return out.append('"').toString();
    }

    void flush() throws Exception { writer.submit(() -> {}).get(10, TimeUnit.SECONDS); }

    @Override public void close() {
        event("session.close");
        writer.shutdown();
    }
}
