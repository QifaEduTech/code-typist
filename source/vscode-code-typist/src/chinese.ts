import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const words = new Map<string,string>();
const homophones = new Map<string,string[]>();
const han = /^\p{Script=Han}+$/u;

export function lookup(gap: string, overrides: Record<string,string> = {}, candidates = false) {
  if (!/^\p{Script=Han}/u.test(gap)) return;
  if (!words.size) {
    for (const line of readFileSync(join(__dirname,'../data/pinyin.txt'),'utf8').split(/\r?\n/)) {
      const [word, py] = line.split(' ');
      if (py) words.set(word, py);
    }
  }
  const chars = Array.from(gap.slice(0,32)).slice(0,16);
  for (const custom of [true,false]) {
    for (let n = Math.min(chars.length, custom ? 16 : 4); n; n--) {
      const word = chars.slice(0,n).join('');
      if (!han.test(word)) continue;
      const py = custom ? overrides[word] : words.get(word);
      if (typeof py !== 'string' || !/^[a-z]{1,96}$/.test(py)) continue;
      const choices = [word];
      if (candidates) {
        if (!homophones.size) {
          for (const [w,p] of words) {
            if (w.length === 1 && !/^[\u4e00-\u9fa5]$/.test(w)) continue;
            const list = homophones.get(p) ?? [];
            if (list.length < 4) list.push(w);
            homophones.set(p,list);
          }
        }
        for (const w of homophones.get(py) ?? []) {
          if (w !== word && choices.length < 3 && (!overrides[w] || overrides[w] === py)) choices.push(w);
        }
      }
      return {word,py,choices};
    }
  }
}
