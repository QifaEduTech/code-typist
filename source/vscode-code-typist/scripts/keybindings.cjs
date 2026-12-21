const fs = require('node:fs');
const path = require('node:path');
const file = path.join(__dirname, '..', 'package.json');
fs.mkdirSync(path.join(__dirname, '..', 'dist'), { recursive: true });
const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
const when = 'codeTypist.active && (editorTextFocus || (codeTypist.composing && editorHoverFocused)) && !editorReadonly';
manifest.contributes.keybindings = [
  { key: 'ctrl+alt+h', command: 'codeTypist.show' },
  { key: 'ctrl+alt+,', command: 'codeTypist.start', when: 'editorTextFocus && !editorReadonly' },
  { key: 'ctrl+alt+.', command: 'codeTypist.toggle', when: 'editorTextFocus && !editorReadonly' },
  { key: 'ctrl+alt+/', command: 'codeTypist.restore', when: 'editorTextFocus && !editorReadonly' },
  { key: 'escape', command: 'codeTypist.pause', when: 'codeTypist.active && (editorTextFocus || (codeTypist.composing && editorHoverFocused))' },
  ...[...'abcdefghijklmnopqrstuvwxyz'].flatMap(key =>
    [key, `shift+${key}`].map(key => ({ key, command: 'codeTypist.step', when }))),
  { key: 'space', command: 'codeTypist.confirm', when },
  { key: 'shift+space', command: 'codeTypist.block', when },
  { key: 'backspace', command: 'codeTypist.back', when: when + ' && codeTypist.composing' },
  { key: 'ctrl+z', mac: 'cmd+z', command: 'codeTypist.cancel', when: when + ' && codeTypist.composing' },
  ...['enter', 'tab', ...'0123456789', '`', '-', '=', '[', ']', '\\', ';', "'", ',', '.', '/']
    .flatMap(key => [key, `shift+${key}`].map(key => ({ key, command: 'codeTypist.block', when })))
];
fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n');
