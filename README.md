# code-typist

在两个 IDE 里把**删掉的代码逐字敲回来**的插件。不是代码补全，也不是 AI 生成代码。

导入一份完整原稿作为独立快照，删掉文件里的一段或多段代码，然后每按一个英文字母键，插件按光标位置把原稿的下一个字符补回去；换行及其缺失缩进合并为一步。它不自动播放、不接管系统键盘、不使用剪贴板。

| 平台 | 当前版本 | 安装包 |
| --- | --- | --- |
| PyCharm 2023.3.7 / 2026.1.3 | 0.7.0 | `installers/CodeTypist-0.7.0.zip` |
| VS Code 1.95+ | 0.4.0 | `installers/code-typist-0.4.0.vsix` |

旧版 `0.6.0` / `0.3.0` 保留在 `installers/` 里，可用于回退（不含自动跳转）。

## 安装

**PyCharm**：设置 → 插件 → 齿轮 → 从磁盘安装插件 → 选 `installers/CodeTypist-0.7.0.zip` → 重启。
**VS Code**：扩展面板 → `...` → 从 VSIX 安装 → 选 `installers/code-typist-0.4.0.vsix` → 重新加载窗口。

两端都不需要安装 Python、Node.js 或 IDE SDK。安装包未在市场分发，IDE 可能提示信任本地插件。

## 使用

1. 打开一份确认无误的完整代码文件。
2. 面板里点「从已打开文件导入原稿」，插件立刻保存独立快照（含未保存的修改）。
3. 删除文件中的任意一段或多段代码。
4. `Ctrl+Alt+,` 跟踪当前文件并开始接管。按 A-Z 逐次补回；按下的字母本身不会写入。
5. 光标不必精确停在缺口：当前位置没有缺失时会自动跳到最近的缺失位置再补。
6. `Ctrl+Alt+.` 开始/暂停，`Esc` 暂停，`Ctrl+Alt+/` 整份恢复原稿（可一次原生撤销，不会主动保存文件）。

切换编辑器或窗口失焦会自动暂停。存在选区或多光标时不补字。

## 实现要点

- 每个当前字符都记录自己在原稿中的位置（`origins` 数组），而不是维护一个全局播放指针。
- 初始对齐采用「正向贪心 + 反向唯一性校验」：重复字符存在第二个合法位置时一律标记为未知，**宁可不补也不猜**。
- 补字只发生在光标左右两侧锚点都已知的区间；写入前后核对整份文本，任何不一致立即暂停并保留失败现场。
- 撤销/重做：VS Code 按结果文本回栈匹配（一次撤销可能合并多个编辑），PyCharm 用上一条编辑的逆操作识别。
- 原稿与位置记录按项目/文件隔离持久化，采用临时文件 + 原子替换；VS Code 目录权限 `0600`。
- 诊断日志默认开启（自动日志不含代码正文与物理按键），可手动导出诊断包；包含代码需显式勾选。
- 上限：原稿 200 万 UTF-16 字符；目标文件同。

## 目录

```text
使用说明.md / .txt          使用者文档（两种格式内容相同）
源码构建说明.md              构建与验证
manifest-sha256.json       包内每个文件的字节数与 SHA256
installers/                四个安装包（当前版本 + 旧版）
source/pycharm-code-typist  Java 17 源码、测试、构建脚本
source/vscode-code-typist   TypeScript 源码、测试、锁文件
```

## 构建

```powershell
# PyCharm
cd source/pycharm-code-typist
.\build.ps1 -IdeHome 'C:\Program Files\JetBrains\PyCharm 2023.3.7'
.\test.ps1  -IdeHome 'C:\Program Files\JetBrains\PyCharm 2023.3.7'

# VS Code
cd source/vscode-code-typist
npm ci
npm test
npm run package
```

## 验证现状

- PyCharm `ReferenceTracker` 450 项检查（含 400 组随机多缺口场景）+ 17 项日志检查通过。
- VS Code `node --test` 417 项通过、0 失败。
- 本次未重跑 JetBrains Plugin Verifier、隔离 IDE 运行与 VS Code 宿主按键测试；真实 GUI 交互需自行验收。
- 详见各目录下的 `VALIDATION-*.md`。

## 许可

- `source/vscode-code-typist` 沿用 MIT（见 `LICENSE`）。
- `source/pycharm-code-typist` 目前没有独立许可证文件。
- 第三方 IDE、SDK 与开发依赖的授权独立适用，本仓库不携带它们。

请只在允许使用此类工具的场景使用；第一次请用临时文件练习，正式代码另行备份。
