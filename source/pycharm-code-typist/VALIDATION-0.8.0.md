# 中文输入版本验证记录

PyCharm 0.8.0 通过 2023.3.7 与 2026.1.3 的 SDK 编译。发布 JAR 使用旧版 SDK 编译为 Java 17，jdeps 在两套 SDK 类路径均未报告缺失依赖。450 项跟踪、17 项日志、14 项中文检查通过。macOS PyCharm 2025.2.1.1 隔离无界面运行完成 40 项检查，包括提前空格、预览不写盘、整词确认与原稿恢复。隔离运行限制了其他插件，启动日志报告部分内置插件缺少 Ultimate 模块。未在两个目标版本中启动 IDE，未跑完整 Plugin Verifier，未实测 PyCharm 图形界面浮窗、物理按键与 IME。

## 宿主检查通过项

- test project is registered for native undo
- restore action is registered from the packaged plugin
- restore default shortcut matches platform keymap
- real editor opened
- restore without reference is a no-op
- open-file list reads under lock
- imports unsaved editor text
- reference persisted immediately
- bound editor validation
- early space ignored
- preview never enters document
- space commits entire Chinese word
- starts from unlocked Swing callback
- restores gap through write commands
- complete gap does not add characters
- pause works
- uncertain mapping refuses insertion
- uncertain mapping captures failure snapshot
- metadata export excludes source and failure contents
- export retains environment even after log rotation
- failure export includes exact ambiguity reason
- full export preserves original
- journal includes edits, plan and failure
- automatic journal omits source
- failure remains available after full restore
- automatic panel helper has been removed
- session reload retains original reference
- saved tracking restores deleted text after reload
- whole restore replaces corruption despite selection
- whole restore pauses takeover
- whole restore never overwrites imported snapshot
- whole restore creates an undo entry
- one undo returns entire pre-restore text
- redo restores the original again
- restoring identical content does not create another undo entry
- typing still works after whole restore
- whole restore from empty file after session reload
- read-only file is left untouched
- restore refuses an untracked active file
- import does not save over the original disk file
