# Code Typist 0.7.0 验证记录

日期：2026-12-01。与 VS Code 0.4.0 同步；仅本机构建，未发布到插件市场。

## 本次范围

- 光标处没有缺失代码时，`advanceWithWriteIntent` 先调用 `ReferenceTracker.nearest` 找最近的**可证明**缺口，再补入。
  判定与 `next()` 完全一致：左右原稿位置都必须已知、区间非空、且落在合法字符边界上；来源不明的重复字符不会被当作缺口。
- 距离相同时优先靠前的位置；跳转后光标停在补入内容之后，并滚动到光标。
- 原稿快照（`reference.txt`）、位置记录（`tracking/*.bin`，格式版本 1）、默认快捷键与恢复逻辑未改动。

## 构建

```powershell
.\build.ps1 -IdeHome 'D:\app\PyCharm 2023.3.7'
```

- javac 17.0.12（2023.3.7 内置 JBR），`--release 17`，产物 `build/dist/CodeTypist-0.7.0.zip`（41,047 B）。
- ZIP 内为 `CodeTypist/lib/code-typist.jar`（42,389 B，15 个条目：14 个 class + `META-INF/plugin.xml`），
  描述符 `version=0.7.0`、`since-build=233`、`until-build=261.*`。

## 测试

```powershell
.\test.ps1 -IdeHome 'D:\app\PyCharm 2023.3.7'
```

- `ReferenceTracker: 450 checks passed (400 randomized scenarios)`。新增 13 项断言覆盖：最近缺口、等距取靠前、
  文件末尾缺口、补齐后无缺口返回 -1、来源不明时返回 -1。
- `PASSED 17 diagnostic checks`。

## 安装包

- 文件：`installers/CodeTypist-0.7.0.zip`
- SHA256：`a6d4b609032668ab49b2a7592c9c1cd77c7730db84c97f5974f522e3ea163eb5`

## 未做与边界

- 未重跑 JetBrains Plugin Verifier。0.6.0 的 Compatible 结论属于旧版，未对 0.7.0 复核。
- 未用 2026.1.3 SDK 编译，未做 2023.3.7 / 2026.1.3 隔离运行；2023.3.7 隔离运行此前受许可证限制。
- 未验收真实图形界面与物理按键；跳转后的滚动与光标行为来自代码检查，需在真机复核。
- 自动跳转只在"当前光标无缺口"时触发；整份文件都没有可证明缺口时，仍保持不写入。
- 跳转会移动光标，这是本版的行为变化。0.6.0 不移动光标，可回退到旧包。
