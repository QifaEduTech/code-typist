# Code Typist 0.4.0 验证记录

日期：2026-12-01。与 PyCharm 0.7.0 同步；仅本机打包，未发布到市场。

## 本次范围

- 新增 `ReferenceTracker.nearest()`：从光标向外找最近的**可证明**缺口，等距优先靠前；判定复用 `next()` 的同一套条件。
- `step()` 在光标处无缺口、且 `codeTypist.autoJump` 为 true 时，先跳到最近缺口再补；日志新增 `jumped` 字段，
  状态提示改为「已跳到第 N 行，并补入缺失内容」。
- 移除底部状态栏指示器：`createStatusBarItem`、两种状态文本、点击打开面板的行为一并删除；
  日志写入失败改为在侧栏面板显示一行。接管状态只在面板里可见。
- 新增配置项 `codeTypist.autoJump`（boolean，默认 true）。
- 原稿与位置存储格式（`version: 1`）、快捷键、恢复逻辑未改动。

## 构建与测试

```powershell
npm ci
npm test
npm run package
```

- Node 22.19.0 / npm 10.9.3 / TypeScript 5.9.3 / @vscode/vsce 4.1.0。
- `node --test`：**417 项通过、0 失败**（原 416 项 + 新增 `nearest` 用例：最近缺口、等距靠前、末尾缺口、无缺口、来源不明）。
- 产物 `dist/code-typist-0.4.0.vsix`（22,884 B，9 个条目）；包内 `package.json` 为 version 0.4.0、105 条键位、
  `codeTypist.autoJump` 默认 true。

## 安装包

- 文件：`installers/code-typist-0.4.0.vsix`
- SHA256：`33f072f2b1b098e6b33121e41eb7a1908d3dddf5adaf46d16e733d66d2b4cc28`

## 未做与边界

- 本机未安装桌面版 VS Code，`test:host` / `test:package` 未运行；真实宿主按键、长按、输入法组合输入未验收。
- 未在真实按键下验证"跳转后立即插入"与 VS Code 撤销分组的交互。
- 跳转只在接管期间触发；`Esc` 暂停、`Ctrl+Alt+,` / `Ctrl+Alt+.` / `Ctrl+Alt+/` 行为未改。
- 关闭 `codeTypist.autoJump` 可回到 0.3.0 的行为（不跳转、不动光标）。
