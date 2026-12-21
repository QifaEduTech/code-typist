package local.typist;

import java.util.ArrayDeque;
import java.util.Arrays;
import java.util.Deque;
import java.io.*;
import java.nio.file.*;
import java.nio.charset.StandardCharsets;

/**
 * Tracks provenance, not a global playback cursor. Unknown characters never
 * acquire an arbitrary reference position just because their text repeats.
 */
final class ReferenceTracker {
    private final String source;
    private String text;
    private int[] origins;
    private final Deque<Edit> history = new ArrayDeque<>();
    private final Deque<Edit> future = new ArrayDeque<>();
    private int historySize;
    private String lastChange = "initial_alignment";
    private static final int HISTORY_LIMIT = 1_000_000;

    ReferenceTracker(String source, String current) {
        this.source = source;
        this.text = current;
        origins = align(source, current, 0, source.length());
    }

    synchronized String text() {
        return text;
    }

    synchronized void save(Path path) throws IOException {
        Files.createDirectories(path.getParent());
        Path temporary = Files.createTempFile(path.getParent(), "tracking-", ".tmp");
        try {
            try (DataOutputStream out = new DataOutputStream(new BufferedOutputStream(Files.newOutputStream(temporary)))) {
                out.writeInt(1);
                writeText(out, source);
                writeText(out, text);
                for (int origin : origins) out.writeInt(origin);
            }
            try {
                Files.move(temporary, path, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
            } catch (AtomicMoveNotSupportedException ex) {
                Files.move(temporary, path, StandardCopyOption.REPLACE_EXISTING);
            }
        } finally {
            Files.deleteIfExists(temporary);
        }
    }

    static ReferenceTracker load(Path path, String source, String current) throws IOException {
        return load(path, source, current, reason -> {});
    }

    static ReferenceTracker load(Path path, String source, String current,
                                 java.util.function.Consumer<String> report) throws IOException {
        try (DataInputStream in = new DataInputStream(new BufferedInputStream(Files.newInputStream(path)))) {
            if (in.readInt() != 1) throw new IOException("Unknown tracking format");
            String savedSource = readText(in);
            String savedText = readText(in);
            if (!source.equals(savedSource)) { report.accept("reference_mismatch"); return null; }
            if (!current.equals(savedText)) { report.accept("document_mismatch"); return null; }
            ReferenceTracker tracker = new ReferenceTracker(source, current);
            int previous = -1;
            for (int i = 0; i < current.length(); i++) {
                int origin = in.readInt();
                if (origin < -1 || origin >= source.length()
                        || origin >= 0 && (origin <= previous || source.charAt(origin) != current.charAt(i))) {
                    throw new IOException("Invalid character mapping");
                }
                tracker.origins[i] = origin;
                if (origin >= 0) previous = origin;
            }
            if (in.read() != -1) throw new IOException("Unexpected tracking data");
            tracker.lastChange = "saved_mapping";
            report.accept("saved_mapping");
            return tracker;
        }
    }

    private static void writeText(DataOutputStream out, String value) throws IOException {
        byte[] bytes = value.getBytes(StandardCharsets.UTF_8);
        out.writeInt(bytes.length);
        out.write(bytes);
    }

    private static String readText(DataInputStream in) throws IOException {
        int size = in.readInt();
        if (size < 0 || size > 64 * 1024 * 1024) throw new IOException("Invalid tracking size");
        byte[] bytes = in.readNBytes(size);
        if (bytes.length != size) throw new EOFException("Incomplete tracking file");
        return new String(bytes, StandardCharsets.UTF_8);
    }

    synchronized Plan next(int caret) {
        if (caret < 0 || caret > origins.length) return null;
        int start = caret == 0 ? 0 : origins[caret - 1] < 0 ? -1 : origins[caret - 1] + 1;
        int stop = caret == origins.length ? source.length() : origins[caret];
        if (start < 0 || stop < 0 || start >= stop) return null;
        if (!codePointBoundary(source, start) || !codePointBoundary(source, stop)) return null;
        int end = start + Character.charCount(source.codePointAt(start));
        if (source.charAt(start) == '\n') {
            while (end < stop && (source.charAt(end) == ' ' || source.charAt(end) == '\t')) end++;
        }
        return new Plan(caret, start, source.substring(start, end));
    }

    /**
     * Nearest caret offset whose gap can be filled, searched outwards from the
     * given offset. Equal distances prefer the earlier offset. Only provable
     * gaps are returned; unknown provenance is never treated as a gap.
     */
    synchronized int nearest(int caret) {
        if (caret < 0 || caret > origins.length) return -1;
        int reach = Math.max(caret, origins.length - caret);
        for (int distance = 0; distance <= reach; distance++) {
            int earlier = caret - distance;
            if (earlier >= 0 && next(earlier) != null) return earlier;
            if (distance == 0) continue;
            int later = caret + distance;
            if (later <= origins.length && next(later) != null) return later;
        }
        return -1;
    }

    synchronized String gap(int caret) {
        Plan p = next(caret);
        if (p == null) return "";
        int stop = caret == origins.length ? source.length() : origins[caret];
        return source.substring(p.referenceOffset(), Math.min(stop, p.referenceOffset()+32));
    }

    synchronized boolean uncertainAt(int caret) {
        return caret < 0 || caret > origins.length
                || caret > 0 && origins[caret - 1] < 0
                || caret < origins.length && origins[caret] < 0;
    }

    synchronized java.util.Map<String, Object> diagnostic(int caret) {
        java.util.Map<String, Object> result = new java.util.LinkedHashMap<>();
        boolean valid = caret >= 0 && caret <= origins.length;
        int left = valid ? (caret == 0 ? 0 : origins[caret - 1] < 0 ? -1 : origins[caret - 1] + 1) : -1;
        int right = valid ? (caret == origins.length ? source.length() : origins[caret]) : -1;
        String reason = !valid ? "caret_out_of_range" : left < 0 && right < 0 ? "both_anchors_unknown"
                : left < 0 ? "left_anchor_unknown" : right < 0 ? "right_anchor_unknown"
                : left == right ? "no_gap" : left > right ? "anchors_reversed"
                : !codePointBoundary(source, left) || !codePointBoundary(source, right) ? "unicode_boundary" : "ready";
        result.put("reason", reason);
        result.put("caret", caret);
        result.put("sourceLength", source.length());
        result.put("documentLength", text.length());
        result.put("leftReference", left);
        result.put("rightReference", right);
        int begin = Math.max(0, Math.min(origins.length, caret - 12));
        int end = Math.max(begin, Math.min(origins.length, caret + 12));
        result.put("mappingStart", begin);
        result.put("mapping", Arrays.copyOfRange(origins, begin, end));
        result.put("undoDepth", history.size());
        result.put("redoDepth", future.size());
        result.put("lastChange", lastChange);
        return result;
    }

    synchronized String diagnosticSnapshot() {
        return DiagnosticLog.json(java.util.Map.of("source", source, "current", text, "origins", origins));
    }

    void replace(int offset, String removed, String inserted) {
        replace(offset, removed, inserted, null);
    }

    synchronized void replace(int offset, String removed, String inserted, Plan planned) {
        if (offset < 0 || offset + removed.length() > text.length()
                || !text.regionMatches(offset, removed, 0, removed.length())) {
            throw new IllegalStateException("Document event does not match tracked text");
        }
        if (removed.equals(inserted)) { lastChange = "no_change"; return; }
        int[] added;
        Edit previous = history.peek();
        Edit redo = future.peek();
        if (planned != null) {
            Plan actual = next(offset);
            boolean word = actual != null && planned.documentOffset() == offset &&
                    planned.referenceOffset() == actual.referenceOffset() &&
                    inserted.matches("\\p{IsHan}{1,16}") && gap(offset).startsWith(inserted);
            if ((!planned.equals(actual) && !word) || !removed.isEmpty() || !inserted.equals(planned.content())) {
                throw new IllegalStateException("Insertion plan is stale");
            }
            added = sequence(planned.referenceOffset(), inserted.length());
            lastChange = "planned_insert";
            remember(offset, removed, inserted, added);
        } else if (previous != null && previous.offset == offset
                && previous.inserted.equals(removed) && previous.removed.equals(inserted)) {
            history.pop();
            historySize -= previous.weight();
            future.push(previous);
            added = previous.before;
            lastChange = "undo_inferred";
        } else if (redo != null && redo.offset == offset
                && redo.removed.equals(removed) && redo.inserted.equals(inserted)) {
            future.pop();
            history.push(redo);
            historySize += redo.weight();
            added = redo.after;
            lastChange = "redo_inferred";
        } else {
            int left = offset == 0 ? 0 : origins[offset - 1] < 0 ? -1 : origins[offset - 1] + 1;
            int rightIndex = offset + removed.length();
            int right = rightIndex == origins.length ? source.length() : origins[rightIndex];
            added = left >= 0 && right >= left ? align(source, inserted, left, right) : unknown(inserted.length());
            lastChange = inserted.isEmpty() ? "delete" : left >= 0 && right >= left ? "local_alignment" : "unknown_insertion";
            remember(offset, removed, inserted, added);
        }
        int[] next = new int[origins.length - removed.length() + inserted.length()];
        System.arraycopy(origins, 0, next, 0, offset);
        System.arraycopy(added, 0, next, offset, added.length);
        System.arraycopy(origins, offset + removed.length(), next, offset + added.length,
                origins.length - offset - removed.length());
        text = text.substring(0, offset) + inserted + text.substring(offset + removed.length());
        origins = next;
    }

    private void remember(int offset, String removed, String inserted, int[] added) {
        future.clear();
        Edit edit = new Edit(offset, removed, inserted,
                Arrays.copyOfRange(origins, offset, offset + removed.length()), added);
        history.push(edit);
        historySize += edit.weight();
        while (history.size() > 256 || historySize > HISTORY_LIMIT) {
            historySize -= history.removeLast().weight();
        }
    }

    private static int[] align(String source, String current, int start, int end) {
        int[] earliest = unknown(current.length());
        int cursor = start;
        boolean subsequence = true;
        for (int i = 0; i < current.length(); i++) {
            while (cursor < end && source.charAt(cursor) != current.charAt(i)) cursor++;
            if (cursor == end) {
                subsequence = false;
                break;
            }
            earliest[i] = cursor++;
        }
        if (subsequence) {
            cursor = end - 1;
            for (int i = current.length() - 1; i >= 0; i--) {
                while (cursor >= start && source.charAt(cursor) != current.charAt(i)) cursor--;
                if (earliest[i] != cursor) earliest[i] = -1;
                cursor--;
            }
            return earliest;
        }
        // Changed text can be unknown locally without invalidating both ends.
        int[] result = unknown(current.length());
        int prefix = 0;
        while (prefix < current.length() && start + prefix < end
                && current.charAt(prefix) == source.charAt(start + prefix)) {
            result[prefix] = start + prefix;
            prefix++;
        }
        int right = current.length() - 1;
        cursor = end - 1;
        while (right >= prefix && cursor >= start + prefix
                && current.charAt(right) == source.charAt(cursor)) {
            result[right--] = cursor--;
        }
        return result;
    }

    private static int[] unknown(int length) {
        int[] result = new int[length];
        Arrays.fill(result, -1);
        return result;
    }

    private static int[] sequence(int start, int length) {
        int[] result = new int[length];
        for (int i = 0; i < length; i++) result[i] = start + i;
        return result;
    }

    private static boolean codePointBoundary(String text, int offset) {
        return offset == 0 || offset == text.length()
                || !Character.isHighSurrogate(text.charAt(offset - 1))
                || !Character.isLowSurrogate(text.charAt(offset));
    }

    record Plan(int documentOffset, int referenceOffset, String content) {}
    private record Edit(int offset, String removed, String inserted, int[] before, int[] after) {
        int weight() { return before.length + after.length; }
    }
}
