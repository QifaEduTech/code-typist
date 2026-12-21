# 中文输入版本验证记录

VS Code 0.5.0 在 macOS arm64、VS Code 1.150.0 上使用独立配置安装 VSIX。429 项单元测试、20 项首次启动检查及 1 项重启检查全部通过。覆盖渲染进程按键、拼音预览时保存、提前与重复空格、退格、撤销、浮窗、切换文件、重启、词库、旧模式、中英文混排与缺口保护。输入法通过 Chromium 组合输入和提交事件模拟，未验证 Windows 真机、微软拼音、搜狗或 macOS 原生候选窗。

## 宿主检查通过项

- host: restore refuses a missing reference
- host: ambiguous location is logged and explicit exports preserve failure evidence without changing original
- host: import uses unsaved editor content and stores it immediately
- host: whole restore, undo, redo and subsequent typing with "\n"
- host: direct edits restore exact Python indentation and quoting with "\n"
- host: whole restore, undo, redo and subsequent typing with "\r\n"
- host: direct edits restore exact Python indentation and quoting with "\r\n"
- host: native delete, undo and redo preserve exact repeated-letter positions
- host: selection and multiple carets never get overwritten
- host: batched edits from multiple deletions preserve separate gaps
- host: switching file pauses and paused deletion is still tracked
- host: queued keystrokes serialize without skipping or duplicate insertion
- host: whole restore cancels queued typing and handles an in-flight edit
- host: Chinese preview, real keys, early space, save, backspace, confirmation and undo
- host: unexpected input pauses and uncertain caret cannot jump to second gap
- host: mixed text, queued keys and partial deletion
- host: candidate popup keeps keyboard focus and IME composition pauses takeover
- host: custom pronunciation, caret movement, restore, legacy mode and file switching
- host: real renderer keyboard events honor start, letters, blocking, pause and panel shortcuts
- host: close and reopen restores the original, then leaves a saved gap for restart
- host: reference and exact repeated-character mapping survive actual process restart
