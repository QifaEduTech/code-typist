# 0.4.2 线程访问修复验证

日期：2026-11-03。仅修改独立 PyCharm 插件，未修改学生项目、VS Code 扩展、用户 IDE 配置或已保存的原稿。未发布插件市场。

## 原因与修复

用户日志指向 `TypistToolWindow.Session.importOpenFile` 调用 `FileDocumentManager.getDocument` 时缺少读锁。Swing EDT 不等于已获得模型读取权限。

- 打开文件列表、文档快照、磁盘文件对应文档、当前编辑器、内容验证及位置刷新使用显式短读操作。
- 文件选择对话框和导入快照的磁盘写入位于读操作之外。
- 原始按键分发进入补字前取得写意图锁；插字和光标移动在同一个写命令中完成。
- 插件 ID、原稿保存目录、快照/位置记录格式、补字算法和快捷键保持不变。
- 新增测试专用启动器 `src/integration` 和 `test-threading.ps1`，不包含在交付 ZIP 中。

## 已完成

1. PyCharm 2023.3.7（233.15619.17）和 2026.1.3（261.25134.203）SDK 各自编译通过。最终 ZIP 使用 2023.3.7 SDK，Java release 17。
2. 两套运行时各运行 `test.ps1`：437 项通过，包括 400 组随机删除恢复。
3. Plugin Verifier 1.411 离线验证最终 ZIP：两个版本均为 Compatible。报告在 `build/verification-0.4.2`。
4. 最终 ZIP 在 2026.1.3 无界面 IDE 中通过 13 项运行时检查。使用真实文档/编辑器服务，在 `isReadAccessAllowed() == false` 的 Swing 用户活动上下文调用插件。覆盖打开文件列表、未保存内容导入、立即保存快照、绑定验证、开始、补回缺口、补完不多字、暂停、重载会话后保留原稿和位置，以及不覆盖磁盘原文件。
5. 最终运行日志未出现 `Read access is allowed`、`Write access is allowed` 或 `Write-unsafe context`。结果：`build/threading-261.25134.203-28c6b91a57d24ac881b9e98654a75c99/result.txt`。
6. 对照加载旧 ZIP 0.4.1，以 `-LegacyImportProbe` 调用原导入入口，IDE 日志复现 `Read access is allowed from inside read-action only`，堆栈指向 `Session.importOpenFile`。随后测试因无界面环境无法显示对话框而退出，不能把该退出当作修复版失败。对照日志：`build/threading-261.25134.203-4ddff30cc5d649b890b52a48eb9e8baf/log/idea.log`。

隔离测试不读取用户原稿，全部配置、系统缓存、插件副本和示例文件在本项目 `build/threading-*`。测试进程已退出。

## 提示与未测试

- 验证器对两个版本均提示 2 处实验 API 使用（WriteIntentReadAction），新版额外提示 11 处弃用 API 使用（ReadAction.compute）。API 在这两套 SDK 内仍可用；为兼容旧版保留调用，不能保证未来大版本。
- 隔离环境显式限制加载的插件集合，IDE 日志含未选中 bundled 插件的加载提示；未发现 Code Typist 的线程违规。2026.1.3 SDK 的部分非依赖组件布局警告与 0.4.1 验证时相同。
- 2023.3.7 的无界面运行因隔离配置没有许可证而报 `No valid license found`，未完成运行时验收，未尝试绕过授权。该版本本次仅通过编译、核心测试及二进制兼容检查。
- 无界面测试直接调用选择对话框前后的真实插件逻辑，不代替可视化按钮、模态窗口和物理键盘测试；未测试用户现有快捷键冲突、中文输入法或整套 IDE 关闭重启。本次持久化运行时检查是关闭并重新创建插件会话，不是整机重启。
- 测试工具初次编译遇到新旧 SDK 方法签名差异，已调整；初次启动器注册名称错误，已修正；第一次写入测试未标记用户活动上下文导致测试自身写安全提示，已修正后重新运行；并发测试的毫秒目录名碰撞改为 GUID，最终独立目录复测通过。

## 安装包

- 文件：`build/dist/CodeTypist-0.4.2.zip`
- SHA256：`1945224b7d782004556906e102499ca0fd194520208ece64874490aee7ca7e04`
- 安装：设置 > 插件 > 齿轮 > 从磁盘安装插件，选择 ZIP 后重启。版本应显示 0.4.2。
- 同一 IDE 配置目录内升级无需清除原稿或重新导入。不要把已删除代码的文件重新导入覆盖原稿。跨 IDE 大版本的配置迁移仍按 README 单独备份处理。
