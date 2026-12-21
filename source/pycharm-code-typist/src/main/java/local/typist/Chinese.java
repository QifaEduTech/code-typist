package local.typist;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;

final class Chinese {
    record Word(String text, String py) {}
    private static final Map<String,String> words = new LinkedHashMap<>();
    static {
        try (var input = Chinese.class.getResourceAsStream("/META-INF/typist/pinyin.txt")) {
            if (input != null) {
                var reader = new BufferedReader(new InputStreamReader(input, StandardCharsets.UTF_8));
                for (String line; (line = reader.readLine()) != null;) {
                    int split = line.indexOf(' ');
                    if (split > 0) words.put(line.substring(0, split), line.substring(split + 1));
                }
            }
        } catch (IOException ex) { words.clear(); }
    }
    static Word lookup(String gap, Properties prefs) {
        int length = gap.codePointCount(0, gap.length());
        for (boolean custom : new boolean[]{true,false}) {
            int max = Boolean.parseBoolean(prefs.getProperty("smart","true")) ? (custom ? 16 : 4) : 1;
            for (int n = Math.min(max,length); n > 0; n--) {
                String word = gap.substring(0,gap.offsetByCodePoints(0,n));
                String py = custom ? prefs.getProperty(word) : words.get(word);
                if (py != null && py.matches("[a-z]{1,96}") && word.matches("\\p{IsHan}+")) return new Word(word,py);
            }
        }
        return null;
    }
    static String choices(Word word, Properties prefs) {
        StringBuilder result = new StringBuilder("  〔1." + word.text());
        int n = 1;
        for (var e : words.entrySet()) {
            if (!word.py().equals(e.getValue()) || word.text().equals(e.getKey()) ||
                    !word.py().equals(prefs.getProperty(e.getKey(),word.py()))) continue;
            if (word.text().length() == 1 && !e.getKey().matches("[一-龥]")) continue;
            result.append("  ").append(++n).append('.').append(e.getKey());
            if (n == 3) break;
        }
        return result.append("〕").toString();
    }
}
