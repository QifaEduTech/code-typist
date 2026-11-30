package local.typist;

import java.util.Random;

public final class ReferenceTrackerTest {
    private static int checks;

    private static void eq(Object actual, Object expected) {
        checks++;
        if (!java.util.Objects.equals(actual, expected))
            throw new AssertionError("Expected [" + expected + "], got [" + actual + "]");
    }

    private static ReferenceTracker tracker(String text) {
        return new ReferenceTracker(text, text);
    }

    private static void delete(ReferenceTracker tracker, int start, int end) {
        tracker.replace(start, tracker.text().substring(start, end), "");
    }

    private static int type(ReferenceTracker tracker, int caret, String expected) {
        ReferenceTracker.Plan plan = tracker.next(caret);
        if (plan == null) throw new AssertionError("No plan at " + caret + " in " + tracker.text());
        eq(plan.content(), expected);
        tracker.replace(caret, "", plan.content(), plan);
        return caret + plan.content().length();
    }

    private static int fill(ReferenceTracker tracker, int caret) {
        int guard = 100_000;
        while (tracker.next(caret) != null) {
            if (--guard == 0) throw new AssertionError("Insertion loop");
            ReferenceTracker.Plan plan = tracker.next(caret);
            tracker.replace(caret, "", plan.content(), plan);
            caret += plan.content().length();
        }
        return caret;
    }

    public static void main(String[] args) throws Exception {
        java.nio.file.Path saved = java.nio.file.Files.createTempFile("typist-test-", ".bin");
        try {
            ReferenceTracker original = tracker("aaaa\n    repeated\n");
            delete(original, 1, 3);
            original.save(saved);
            ReferenceTracker restored = ReferenceTracker.load(saved, "aaaa\n    repeated\n", original.text());
            eq(restored.next(1).referenceOffset(), 1);
            fill(restored, 1);
            eq(restored.text(), "aaaa\n    repeated\n");
            eq(ReferenceTracker.load(saved, "changed", original.text()), null);
            eq(ReferenceTracker.load(saved, "aaaa\n    repeated\n", "external edit"), null);
            restored.save(saved);
            eq(ReferenceTracker.load(saved, restored.text(), restored.text()).next(1), null);
            java.nio.file.Files.write(saved, new byte[] {0, 0, 0, 1});
            boolean rejected = false;
            try {
                ReferenceTracker.load(saved, "", "");
            } catch (java.io.IOException expected) {
                rejected = true;
            }
            eq(rejected, true);
        } finally {
            java.nio.file.Files.deleteIfExists(saved);
        }
        String source = "a = 10\nb = 20\nc = 30\n";
        ReferenceTracker t = tracker(source);
        delete(t, 11, 13);
        delete(t, 5, 6);
        eq(t.text(), "a = 1\nb = \nc = 30\n");
        type(t, 10, "2");
        type(t, 11, "0");
        type(t, 5, "0");
        eq(t.text(), source);
        eq(t.next(6), null);

        // A changed area must not prevent completion in a different area.
        t.replace(0, "", "# local\n");
        int at = t.text().indexOf("30");
        delete(t, at, at + 2);
        fill(t, at);
        eq(t.text(), "# local\n" + source);
        eq(t.next(1), null);

        // Each deletion retains exact provenance even with identical text.
        t = tracker("aaaa");
        delete(t, 1, 3);
        eq(t.next(1).referenceOffset(), 1);
        type(t, 1, "a");
        delete(t, 1, 2);
        t.replace(1, "", "a"); // Native undo of Backspace.
        eq(t.next(2).referenceOffset(), 2);
        fill(t, 2);
        eq(t.text(), "aaaa");

        t = tracker("abcdef");
        delete(t, 1, 5);
        t.replace(1, "", "bcde"); // Undo.
        eq(t.next(1), null);
        delete(t, 1, 5); // Redo.
        fill(t, 1);
        eq(t.text(), "abcdef");

        t = tracker("0123456789");
        delete(t, 6, 8);
        delete(t, 2, 4);
        t.replace(2, "", "23");
        t.replace(6, "", "67");
        eq(t.text(), "0123456789");
        delete(t, 6, 8);
        delete(t, 2, 4);
        fill(t, 4);
        fill(t, 2);
        eq(t.text(), "0123456789");

        source = "if ok:\n    work()\nreturn ok\n";
        t = tracker(source);
        int gap = source.indexOf('\n');
        delete(t, gap, source.indexOf("return"));
        int caret = type(t, gap, "\n    ");
        fill(t, caret);
        eq(t.text(), source);
        delete(t, gap, gap + 1); // Existing indentation must not be duplicated.
        type(t, gap, "\n");
        eq(t.text(), source);

        t = tracker("abc");
        t.replace(1, "b", "X");
        eq(t.next(2), null);
        delete(t, 1, 2);
        type(t, 1, "b");
        eq(t.text(), "abc");
        delete(t, 0, 3);
        fill(t, 0);
        eq(t.text(), "abc");

        // Startup inference supports multiple deletions, but never guesses
        // which of several identical characters survived before tracking.
        source = "a = 10\nb = 20\nc = 30\n";
        t = new ReferenceTracker(source, "a = 1\nb = \nc = 30\n");
        fill(t, 10);
        fill(t, 5);
        eq(t.text(), source);
        t = new ReferenceTracker("aaaa", "aa");
        eq(t.next(1), null);
        eq(t.uncertainAt(1), true);

        t = tracker("a\uD83D\uDE00b");
        delete(t, 1, 3);
        type(t, 1, "\uD83D\uDE00");
        eq(t.text(), "a\uD83D\uDE00b");

        t = tracker("abc");
        delete(t, 1, 2);
        ReferenceTracker.Plan stale = t.next(1);
        t.replace(1, "", "X");
        boolean rejected = false;
        try { t.replace(1, "", stale.content(), stale); }
        catch (IllegalStateException ex) { rejected = true; }
        eq(rejected, true);
        eq(t.text(), "aXc");

        // Nearest gap search uses the same acceptance rules as next().
        t = tracker("a = 10\nb = 20\nc = 30\n");
        delete(t, 11, 13);
        delete(t, 5, 6);
        eq(t.text(), "a = 1\nb = \nc = 30\n");
        eq(t.nearest(0), 5);
        eq(t.nearest(5), 5);
        eq(t.nearest(t.text().length()), 10);
        fill(t, t.nearest(t.text().length()));
        fill(t, 5);
        eq(t.text(), "a = 10\nb = 20\nc = 30\n");
        eq(t.nearest(0), -1);

        t = tracker("abcdef");
        delete(t, 1, 2);
        delete(t, 3, 4);
        eq(t.text(), "acdf");
        eq(t.nearest(2), 1);
        eq(t.nearest(4), 3);

        t = tracker("abc");
        delete(t, 2, 3);
        eq(t.nearest(0), 2);
        fill(t, 2);
        eq(t.text(), "abc");

        ReferenceTracker ambiguous = new ReferenceTracker("aaaa", "aa");
        eq(ambiguous.nearest(0), -1);
        eq(ambiguous.nearest(1), -1);

        // Random multi-gap deletions, filled in arbitrary caret order.
        Random random = new Random(20261029);
        for (int trial = 0; trial < 400; trial++) {
            StringBuilder original = new StringBuilder();
            for (int i = 0; i < 100; i++) original.append("aab ()\n\t".charAt(random.nextInt(8)));
            t = tracker(original.toString());
            for (int step = 0; step < 12 && !t.text().isEmpty(); step++) {
                int start = random.nextInt(t.text().length());
                int end = start + 1 + random.nextInt(t.text().length() - start);
                delete(t, start, end);
            }
            int attempts = 0;
            while (!t.text().equals(original.toString())) {
                if (++attempts > 100) throw new AssertionError("Gaps not recoverable");
                int chosen = -1;
                int available = 0;
                for (int i = 0; i <= t.text().length(); i++) {
                    if (t.next(i) != null && random.nextInt(++available) == 0) chosen = i;
                }
                if (chosen < 0) throw new AssertionError("Lost provenance");
                fill(t, chosen);
            }
            eq(t.text(), original.toString());
        }
        System.out.println("ReferenceTracker: " + checks + " checks passed (400 randomized scenarios)");
    }
}
