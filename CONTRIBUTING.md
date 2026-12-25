# 贡献指南（Contributing to Alight）

> **English Summary**: Thank you for your interest in **Alight**! Alight is a focused, lightweight Windows command hub built with Tauri v2, React, TypeScript, and Rust. Before opening a PR, please read the environment requirements, check commands, and scope guidelines below—we intentionally keep Alight vertical and bloat-free rather than building a general-purpose plugin store.

感谢你对 **Alight** 的关注！无论是提交 Bug 反馈、改进文档、优化交互还是贡献代码，都非常欢迎。在动手前，请先了解本项目的定位与开发约定。

## 项目定位与 PR 建议

- **垂直克制，不做大而全**：Alight 起源于个人高频日常需求（极速启动、无防抖计算与口语换算、流式命令行、Clash 状态与规则联动、BitLocker 加密盘工作台），不计划引入第三方插件沙盒、账号云同步或重型前端依赖。
- **小步提交，先沟通再大改**：涉及新模块、架构调整或大幅交互改动，建议先提 [Feature Request](https://github.com/lj331/alight/issues/new?template=feature_request.md) 讨论边界与必要性，再提 Pull Request。
- **隐私与脱敏底线**：提交代码、测试夹具、截图或日志前，请务必检查其中不含本机绝对路径、个人用户名、代理端口、密钥或私有规则数据。

## 开发环境要求

- **操作系统**：Windows 10 / Windows 11（`x86_64`）
- **Node.js**：`v20+`（推荐 `v22` LTS）
- **包管理器**：`pnpm`（`v10+`）
- **Rust 工具链**：`stable-x86_64-pc-windows-msvc`（需安装 Visual Studio Build Tools C++ 桌面开发组件与 Windows 10/11 SDK）
- **运行时**：Microsoft Edge WebView2 Runtime（Windows 11 默认内置）

## 常用开发与校验命令

```powershell
# 1. 安装前端依赖
pnpm install

# 2. 启动开发模式（前端 Vite + Rust Tauri 热重载）
pnpm tauri dev

# 3. TypeScript 类型检查
pnpm typecheck

# 4. 运行前端单元测试（Vitest）
pnpm test

# 5. 运行 Rust 单元测试
cargo test --manifest-path src-tauri/Cargo.toml

# 6. 构建 Release 生产安装包（NSIS）
pnpm tauri build
```

## 代码规范与质量要求

1. **零重型前端计算/工具库**：核心计算器与单位换算保持零外部重型库依赖，确保每敲入一个字符都能同步零延迟求值。
2. **原生桌面质感与低内存原则**：
   - 保持辅助窗口（设置中心、托盘菜单）的按需创建与闲置回收机制，避免常驻多余 WebView2 进程。
   - 避免在主窗热键呼出路径执行全盘扫描或阻塞主线程的同步 IO。
3. **跨模块一致性与本地化**：界面文案保持简洁统一的简体中文表达，不出现跨平台符号（如 `⌘`）或面向普通用户的底层代码术语。
4. **提交前必跑全量检查**：提 PR 前请确保 `pnpm typecheck`、`pnpm test` 与 `cargo test --manifest-path src-tauri/Cargo.toml` 全部通过；如有新增核心逻辑，请附带对应的单元测试。
5. **版本与更新日志**：如涉及版本迭代，需同步维护 `package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json`、`src/core/changelog.ts` 与 `CHANGELOG.md`。

## 提交流程

1. Fork 本仓库并从 `main` 创建特性或修复分支（例如 `feat/clash-status-hint` 或 `fix/vault-lock-guard`）。
2. 完成开发并跑通类型检查与前后端测试。
3. 发起 Pull Request，清晰说明改动背景、测试覆盖范围与实际验证环境（Windows 版本、是否经过 Release 构建验证等）。
