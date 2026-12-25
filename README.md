<div align="center">
  <img src="assets/alight-icon.png" alt="Alight Logo" width="96" height="96" />
  <h1>Alight</h1>
  <p><strong>轻量、克制、零延迟响应的 Windows 效率命令中枢</strong></p>
  <p>
    <a href="https://github.com/lj331/alight/releases">
      <img src="https://img.shields.io/github/v/release/lj331/alight?style=flat-square&color=f59e0b" alt="GitHub Release" />
    </a>
    <a href="https://github.com/lj331/alight/blob/main/LICENSE">
      <img src="https://img.shields.io/github/license/lj331/alight?style=flat-square&color=3b82f6" alt="MIT License" />
    </a>
    <img src="https://img.shields.io/badge/Platform-Windows%2010%2F11%20x64-0ea5e9?style=flat-square" alt="Windows 10/11 x64" />
    <img src="https://img.shields.io/badge/Tauri-v2-24C8DB?style=flat-square" alt="Tauri v2" />
  </p>
</div>

> **English Summary**: **Alight** is a lightweight, focused Windows command hub built with Tauri v2, React, TypeScript, and Rust. Started as a personal daily-driver launcher, it prioritizes instant response, low idle memory (~4 MB in power-saving reclaim mode), zero-debounce math & Chinese unit conversion, embedded streaming CLI execution, Clash proxy/TUN toggling, and a self-contained BitLocker VHDX vault—without an all-in-one plugin store. Code was co-authored and iterated with AI assistance.

> [!NOTE]
> **项目定位与开源说明**：Alight 是一款从个人自用起家的垂直效率工具，功能针对性强、**不做大而全的第三方插件商店**；代码全程由 AI 辅助协同编写与迭代，欢迎同好下载试用、Fork 二次定制或通过 Issue 交流反馈。

---

## 核心特性详解

### 1. 极速应用启动与高频速览
- **后台缓存索引**：后台索引开始菜单与自定义目录中的快捷方式及可执行项，呼出时零实时全盘遍历。
- **中文拼音与首字母检索**：内置拼音全拼、首字母缩写与模糊匹配，搭配 `MRU` 最近使用频次智能排序。
- **常用项一键置顶（Pin）**：支持将高频应用或命令置顶固定，避免在长列表中反复检索。
- **空查询态高频速览 + Clash 实时开关**：呼出主框且尚未输入任何字符时，直接呈现置顶与高频常用项，并在顶部/状态区提供 **Clash 实时代理状态一键开关**。

### 2. 零防抖同步计算器
- **零延迟字符级求值**：内置零依赖递归下降表达式解析器（不引入 `mathjs` 等重型前端计算库），每敲一个字符即同步得出结果。
- **完整运算支持**：支持一元负号、右结合幂运算、隐式乘法、前导小数、百分数与括号百分数、取模，以及 **14 个常用数学函数**（三角函数、对数、平方根、绝对值、取整等）与千分位复制。
- **历史计算抽屉**：可按 `↓` 呼出本地持久化的历史计算抽屉，回溯与复用过往表达式。

### 3. 自然中文口语换算与实时汇率
- **口语化输入即换算**：支持自然中文口语表达与自定义连接词（如 `100美元换人民币`、`32px转rem`、`25摄氏度等于多少华氏度`），零防抖实时给出结果。
- **9 维度单位与多类工具**：覆盖 `px/rem`、长度、重量、容积、面积、速度、温度、存储容量、时间 9 大单位维度，并内置 **HEX / RGB / RGBA / HSL 色值互转**、**Unix 时间戳解析**与**二/八/十/十六进制双向换算**。
- **12 小时缓存实时汇率**：自动通过公开接口拉取汇率并本地缓存 12 小时，离线或网络异常时平滑回退至内置参考汇率。

### 4. 内嵌流式命令行（Run）与免编译脚本扩展
- **安全前缀触发**：默认使用 `.` 触发命令行模式（自动避让 `.5` 等合法小数输入），支持 **PowerShell / CMD / Windows Terminal（WT）** 三种终端形态。
- **0ms 实时流式输出**：支持命令执行后主窗内嵌实时流式回显输出，按 `Ctrl+C` 或 `Esc` 可安全清理完整子进程树，也支持独立终端打开与管理员提权运行，并记录预设命令与运行历史。
- **免编译脚本扩展**：扫描用户脚本目录下的 `.ps1` / `.bat` / `.cmd` / `.py` 文件，通过 `# @title`、`# @alias`、`# @mode` 等注释元数据即可直接注册为 Alight 命令并支持 `output` 流式回显。

### 5. Clash 代理总开关与分流规则
- **记忆型代理总开关**：智能联动切换 **系统代理（System Proxy）** 与 **TUN 模式**，记住上次偏好状态并支持运行模式（Rule / Global / Direct）快速切换。
- **分层客户端适配**：
  - **一级完整支持**：**Clash Party（Mihomo Party）**、**Clash Verge Rev**（完整读取配置、命名管道 / API 控制与规则覆写）。
  - **二级通用兼容**：**Clash Nyanpasu**、**FlClash** 及任意兼容 **Mihomo Controller** 的客户端。
- **分流规则 JS 覆写与热重载**：支持在 Alight 中快速读写与维护分流规则 JS 覆写脚本（保留必要网络护栏），并通过本地接口触发内核热重载。

### 6. 自包含 BitLocker 私密保险库
- **独立 VHDX 加密盘工作台**：内置自包含 BitLocker VHDX 驱动引擎（首次运行释放至用户应用数据目录），无需额外下载外部工具包。
- **开箱即用的首次引导**：首次引导页即可直接完成私密保险库功能开关、初始化新建 VHDX 加密盘或加载已有 `.vhdx` 加密镜像。
- **即发即走锁定与自动上锁**：支持 48 位恢复密钥保护、一键解锁/锁定、空闲或定时自动上锁，以及安全断开后台索引占用后再上锁。

### 7. 可选外部工具集成（默认关闭）
- 支持按需桥接本地桌面工具 **Arke**（文件搜索）、**Tools3000**（待办/全文检索）与 **Argus**（系统/进程只读速查）。
- 三项联动 **默认全部关闭**，平时零常驻进程与内存开销；未安装对应工具时不会打扰普通用户，可在设置中心按需开启。

### 8. 原生桌面质感与极致内存治理
- **双主题与原生材质同步**：支持 **浅色 / 深色 / 跟随系统** 与 **Acrylic / Mica / 纯色** 材质切换，主搜索框、独立设置中心、定制毛玻璃托盘菜单及 Win32 原生分层 HUD 轻通知统一视觉表现。
- **双待机内存策略**：按任务管理器同口径的 `PrivateWorkingSetSize` 统计独占物理内存；开启 **省电自动回收** 模式后，闲置自动销毁 WebView2 主窗，常驻宿主进程仅约 **4 MB**。
- **桌面细节打磨**：按显示器指纹独立记忆窗口拖拽位置、每次呼出自动恢复预设中/英文输入法状态、二级页面通用 `Backspace` 返回与 `Esc` 逐级收起。

### 9. 备份迁移、极简引导与自动更新
- **`.alightpack` 配置备份与迁移**：支持导出/还原完整配置、常用置顶与快捷命令快照，**兼容导入旧版 `.kitepack` 备份**，默认保护跨机本地路径与开机自启开关不被误覆盖；支持从旧版目录无损迁移配置与脚本。
- **极简 1 屏首次引导**：初次启动通过单屏引导快速配置全局热键、外观主题与可选模块（如私密保险库），不设繁琐向导。
- **GitHub Releases 自动更新**：内置新版本检测与静默/被动安装包升级，并支持配置自定义下载镜像加速前缀。

---

## 安装、Windows SmartScreen 提示与 SHA256 校验说明

1. 前往 [Releases](https://github.com/lj331/alight/releases) 下载最新的 `Alight_<版本号>_x64-setup.exe`（当前用户级安装，无需管理员权限）。
2. **关于 Windows SmartScreen 与杀软误报的透明说明**：
   - 本项目目前尚未购买商业代码签名证书，运行未签名安装包时 **Windows SmartScreen** 会弹出「Windows 已保护你的电脑」提示，点击 **「更多信息」→「仍要运行」** 即可。
   - 由于 Alight 内嵌了用于管理 BitLocker VHDX 加密盘与计划任务的 PowerShell 脚本引擎，部分安全软件（如 Windows Defender、火绒等）在启发式扫描下可能会触发误报。
   - 所有官方 Release 均由本仓库 GitHub Actions 公开工作流自动编译产出，源码完全透明。后续计划向 **SignPath Foundation** 申请免费开源代码签名，从根源消除拦截提示。
3. **SHA256 校验步骤**：下载安装包后，对照同版本 Release 中的 `SHA256SUMS.txt` 在 PowerShell 中核验哈希值：

```powershell
Get-FileHash .\Alight_0.2.0_x64-setup.exe -Algorithm SHA256
```

---

## 开源依赖、功能借鉴与协议致谢

### 核心开源依赖

| 组件 / 库 | 用途 | 开源协议 |
| :--- | :--- | :--- |
| [Tauri v2](https://tauri.app/) | 桌面应用外壳、窗口管理、系统托盘与自动更新框架 | `Apache-2.0` / `MIT` |
| [React](https://react.dev/) | 前端界面组件渲染 | `MIT` |
| [Tailwind CSS](https://tailwindcss.com/) | 原子化样式与主题适配 | `MIT` |
| [pinyin-pro](https://github.com/zh-lx/pinyin-pro) | 中文应用名称拼音与首字母检索 | `MIT` |
| [windows-rs](https://github.com/microsoft/windows-rs) | Win32 API 绑定（热键、DWM 材质、内存统计、IME、HUD） | `Apache-2.0` / `MIT` |
| [serde](https://serde.rs/) / `serde_json` | 配置与 IPC 数据序列化 | `Apache-2.0` / `MIT` |
| [base64](https://github.com/marshallpierce/rust-base64) / [png](https://github.com/image-rs/image-png) | 图标与快照数据处理 | `MIT` / `Apache-2.0` |

### 代理客户端生态兼容说明

Alight 对以下开源项目/客户端提供运行状态查询、代理开关或分流规则联动支持：**仅通过本地命名管道（Named Pipe）或本地 HTTP Controller API 进行接口交互，未复制、修改或静态链接上述项目的任何源代码**。

| 项目 | 交互方式 | 原项目开源协议 |
| :--- | :--- | :--- |
| [Mihomo (Clash.Meta)](https://github.com/MetaCubeX/mihomo) | 本地 RESTful Controller HTTP API / Named Pipe | `GPL-3.0` |
| [Clash Party (Mihomo Party)](https://github.com/mihomo-party-org/clash-party) | 本地配置目录探测、覆写脚本与命名管道接口 | `GPL-3.0` |
| [Clash Verge Rev](https://github.com/clash-verge-rev/clash-verge-rev) | 本地配置目录探测与外部控制接口 | `GPL-3.0` |
| [Clash Nyanpasu](https://github.com/libnyanpasu/clash-nyanpasu) | 兼容 Mihomo Controller 通用接口 | `GPL-3.0` |
| [FlClash](https://github.com/chen08209/FlClash) | 兼容 Mihomo Controller 通用接口 | `GPL-3.0` |

### 交互理念借鉴与公开数据源

- **交互与产品理念致敬**：
  - [Raycast](https://www.raycast.com/)（商业闭源产品）—— 简洁的命令面板键盘流与抽屉交互灵感
  - [Keypirinha](https://keypirinha.com/)（闭源免费软件）—— Windows 极致低内存与快速启动哲学
  - [Listary](https://www.listary.com/)（商业闭源产品）—— Windows 高效检索与系统轻量衔接体验
  - [ueli](https://github.com/oliverschwendener/ueli)（`MIT` 开源）—— 模块化桌面启动器架构参考
- **实时汇率公开接口**：`open.er-api.com` / `frankfurter.dev` / `jsdelivr-fx`（本地 12 小时缓存，仅在触发汇率换算时按需请求）。

---

## 从源码构建

### 环境准备

- Windows 10 / 11（`x86_64`）
- Node.js `v20+`（推荐 `v22`）与 `pnpm` `v10+`
- Rust `stable-x86_64-pc-windows-msvc` 工具链（含 Visual Studio C++ Build Tools 与 Windows SDK）
- Microsoft Edge WebView2 Runtime

### 构建步骤

```powershell
git clone https://github.com/lj331/alight.git
cd alight

# 安装依赖
pnpm install --frozen-lockfile

# 运行类型检查与前后端单元测试
pnpm typecheck
pnpm test
cargo test --manifest-path src-tauri/Cargo.toml

# 构建 Release 安装包（产物位于 src-tauri/target/release/bundle/nsis/）
pnpm tauri build
```

更多协作约定与提交规范请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。

---

## License

本项目基于 [MIT License](LICENSE) 开源。
